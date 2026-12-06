/**
 * 配信の作成・リマインド（T07）。
 * - 配信の作成とリマインドは会社の管理者だけ（RLS でも制限）
 * - 送る前に「今日の送信数＋今回の通数」が1日の上限（MAIL_DAILY_LIMIT、既定100）を超えないか確かめ、
 *   超えるなら何も作らず・送らずに理由を返す
 * - 受講リンクは受講者ごとに毎回新しく発行する（リマインドでも新しいリンク）
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext, type DbTx } from "@/lib/db";
import { mailDailyLimit, sendMailBatch, type MailMessage } from "@/lib/email/send";
import { deliveryMail, reminderMail } from "@/lib/email/templates";
import { newToken } from "@/lib/learner/tokens";

import { auditInTx } from "./audit";
import type { DalContext } from "./context";
import { getMyPlanUsageTx, planDenied } from "./plans";
import { learnerLinkUrl } from "./learner-links";

const EDIT_ROLES = ["tenant_owner", "tenant_admin"];

export interface QuotaInfo {
  sentToday: number;
  limit: number;
  remaining: number;
}

export type QuotaExceeded = { ok: false; error: string; quota: QuotaInfo & { needed: number } };
export type SendSummary = { ok: true; sent: number; failed: number; noEmail: number };

function denied(ctx: DalContext): string | null {
  if (ctx.isOem || !ctx.db.tenantId) return "配信とリマインドは各社の管理者が行います";
  if (!EDIT_ROLES.includes(ctx.admin.role ?? "")) return "閲覧のみの権限では配信できません";
  return null;
}

async function quota(tx: DbTx): Promise<QuotaInfo> {
  const { rows } = await tx.execute<{ n: number }>(sql`select app.mail_sent_today() as n`);
  const limit = mailDailyLimit();
  const sentToday = Number(rows[0]?.n ?? 0);
  return { sentToday, limit, remaining: Math.max(limit - sentToday, 0) };
}

function overQuota(q: QuotaInfo, needed: number): QuotaExceeded {
  return {
    ok: false,
    error: `今日送れるメールは残り ${q.remaining} 通です（1日 ${q.limit} 通まで・今日は ${q.sentToday} 通送信済み）。今回は ${needed} 通必要なため、送信しませんでした。対象を減らすか、明日以降に送ってください。`,
    quota: { ...q, needed },
  };
}

function todayJst(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
}

function daysUntil(dueOn: string): number {
  return Math.round((Date.parse(`${dueOn}T00:00:00Z`) - Date.parse(`${todayJst()}T00:00:00Z`)) / 86_400_000);
}

/** 今日の送信状況（画面の表示用） */
export async function getMailQuota(ctx: DalContext): Promise<QuotaInfo> {
  return withDbContext(ctx.db, quota);
}

interface Recipient {
  member_id: string;
  name: string;
  email: string | null;
}

/**
 * 配信できる教材（自社・監修・標準のうち、承認済みの版があるもの）。同じ slug なら自社版を優先。
 * 標準教材は、この会社が今の版を承認しているものだけ（0021。DB の配信のトリガーでも確かめる）
 */
async function resolveCourse(tx: DbTx, slug: string) {
  const { rows } = await tx.execute<{ version_id: string; title: string }>(sql`
    select c.current_version_id as version_id, c.title from public.courses c
     where c.slug = ${slug} and c.current_version_id is not null and c.archived_at is null
       and (c.scope <> 'standard' or exists (select 1 from public.tenant_course_approvals a
                                              where a.tenant_id = app.active_tenant_id() and a.course_version_id = c.current_version_id))
     order by case c.scope when 'tenant' then 0 when 'partner' then 1 else 2 end limit 1`);
  return rows[0] ?? null;
}

/** その版に、この会社で使える動画（会社の動画か共通の動画）があるか */
async function hasVideo(tx: DbTx, versionId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ ok: boolean }>(sql`
    select exists (select 1 from public.course_videos v
                    where v.course_version_id = ${versionId}
                      and (v.tenant_id = app.active_tenant_id() or v.tenant_id is null)) as ok`);
  return rows[0]?.ok === true;
}

async function groupRecipients(tx: DbTx, groupIds: string[]): Promise<Recipient[]> {
  if (groupIds.length === 0) return [];
  const { rows } = await tx.execute<Recipient & Record<string, unknown>>(sql`
    select distinct m.id as member_id, m.name, m.email
      from public.group_members gm join public.members m on m.id = gm.member_id
     where gm.group_id in (${sql.join(groupIds.map((g) => sql`${g}::uuid`), sql`, `)})
       and m.status <> 'inactive'
     order by m.name`);
  return rows;
}

export interface DeliveryPreview {
  courseTitle: string | null;
  /** この会社で使える動画があるか（あれば「動画で受講」を選べる。V07） */
  hasVideo: boolean;
  targets: number;
  withEmail: number;
  quota: QuotaInfo;
}

/** 配信前の確認（対象人数・メールのある人数・今日の残り送信数） */
export async function previewDelivery(ctx: DalContext, courseSlug: string, groupIds: string[]): Promise<DeliveryPreview | { error: string }> {
  const no = denied(ctx);
  if (no) return { error: no };
  return withDbContext(ctx.db, async (tx) => {
    const course = await resolveCourse(tx, courseSlug);
    const people = await groupRecipients(tx, groupIds);
    return {
      courseTitle: course?.title ?? null,
      hasVideo: course ? await hasVideo(tx, course.version_id) : false,
      targets: people.length,
      withEmail: people.filter((p) => p.email).length,
      quota: await quota(tx),
    };
  });
}

async function sendAndLog(
  tx: DbTx,
  ids: { partnerId: string; tenantId: string; deliveryId: string },
  kind: "delivery" | "manual_reminder",
  people: Recipient[],
  build: (p: Recipient & { email: string }, url: string) => MailMessage,
): Promise<SendSummary> {
  const withEmail = people.filter((p): p is Recipient & { email: string } => !!p.email);
  const msgs: MailMessage[] = [];
  for (const p of withEmail) {
    const token = newToken();
    await tx.execute(sql`select app.issue_learner_link(${p.member_id}, ${ids.deliveryId}, ${token.hash})`);
    msgs.push(build(p, learnerLinkUrl(token.raw)));
  }
  const results = await sendMailBatch(msgs);
  let sent = 0;
  for (const [i, p] of withEmail.entries()) {
    const r = results[i];
    if (r.ok) sent++;
    await tx.execute(sql`
      insert into public.mail_logs (partner_id, tenant_id, delivery_id, member_id, kind, to_address, provider_id, status, error)
      values (${ids.partnerId}, ${ids.tenantId}, ${ids.deliveryId}, ${p.member_id}, ${kind}, ${p.email},
              ${r.ok ? r.id : null}, ${r.ok ? "sent" : "failed"}, ${r.ok ? null : r.error})`);
  }
  for (const p of people.filter((x) => !x.email)) {
    await tx.execute(sql`
      insert into public.mail_logs (partner_id, tenant_id, delivery_id, member_id, kind, status, error)
      values (${ids.partnerId}, ${ids.tenantId}, ${ids.deliveryId}, ${p.member_id}, ${kind}, 'skipped_no_email',
              'メールアドレス未登録（受講者管理の「受講リンク」から渡してください）')`);
  }
  return { ok: true, sent, failed: withEmail.length - sent, noEmail: people.length - withEmail.length };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 配信を作り、対象者に受講リンク付きの案内を送る */
export async function createDelivery(
  ctx: DalContext,
  input: { courseSlug: string; groupIds: string[]; dueOn: string; autoRemind: boolean; learningMode?: "slides" | "video" },
): Promise<SendSummary | QuotaExceeded | { ok: false; error: string }> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  if (!DATE.test(input.dueOn) || Number.isNaN(Date.parse(input.dueOn))) return { ok: false, error: "受講期限の日付が正しくありません" };
  const left = daysUntil(input.dueOn);
  if (left < 0) return { ok: false, error: "受講期限は今日以降の日付にしてください" };
  if (left > 366) return { ok: false, error: "受講期限は1年以内にしてください" };
  if (input.groupIds.length === 0) return { ok: false, error: "配信するグループを選んでください" };

  return withDbContext(ctx.db, async (tx) => {
    await tx.execute(sql`select app.lock_mail_quota()`); // 同時の配信・リマインドで上限を超えないよう順番待ち
    const course = await resolveCourse(tx, input.courseSlug);
    if (!course) return { ok: false as const, error: "配信できる版（承認済み）がない教材です。標準教材は、教材ライブラリで「承認」してから配信できます" };
    const people = await groupRecipients(tx, input.groupIds);
    if (people.length === 0) return { ok: false as const, error: "選んだグループに有効な受講者がいません" };
    const q = await quota(tx);
    const needed = people.filter((p) => p.email).length;
    if (needed > q.remaining) return overQuota(q, needed);
    const mode = input.learningMode === "video" ? "video" : "slides";
    // 動画での受講は契約プランで使えるときだけ（0015。DB のトリガーでも確かめる）
    const planNo = mode === "video" ? planDenied(await getMyPlanUsageTx(tx), "video_lesson", "動画での受講") : null;
    if (planNo) return { ok: false as const, error: planNo };
    if (mode === "video" && !(await hasVideo(tx, course.version_id))) {
      return { ok: false as const, error: "この教材には動画がまだありません。スライドで受講する配信にしてください" };
    }

    const t = await tx.execute<{ partner_id: string; tenant_id: string; tenant_name: string }>(
      sql`select partner_id, id as tenant_id, display_name as tenant_name from public.tenants where id = app.active_tenant_id()`,
    );
    const ids0 = t.rows[0];
    const d = await tx.execute<{ id: string }>(sql`
      insert into public.deliveries (partner_id, tenant_id, course_version_id, title, due_on, auto_remind, channels, status, created_by, learning_mode)
      values (${ids0.partner_id}, ${ids0.tenant_id}, ${course.version_id}, ${course.title}, ${input.dueOn}::date,
              ${input.autoRemind}, '{email}', 'active', ${ctx.db.userId}, ${mode})
      returning id`);
    const ids = { partnerId: ids0.partner_id, tenantId: ids0.tenant_id, deliveryId: d.rows[0].id };
    for (const g of new Set(input.groupIds)) {
      await tx.execute(sql`insert into public.delivery_targets (partner_id, tenant_id, delivery_id, group_id)
                           values (${ids.partnerId}, ${ids.tenantId}, ${ids.deliveryId}, ${g})`);
    }
    for (const p of people) {
      await tx.execute(sql`insert into public.enrollments (partner_id, tenant_id, delivery_id, member_id)
                           values (${ids.partnerId}, ${ids.tenantId}, ${ids.deliveryId}, ${p.member_id})`);
    }
    const result = await sendAndLog(tx, ids, "delivery", people, (p, url) =>
      deliveryMail(p.email, { memberName: p.name, tenantName: ids0.tenant_name, title: course.title, dueOn: input.dueOn, url }),
    );
    await auditInTx(tx, ctx, {
      action: "delivery.create",
      targetType: "delivery",
      targetId: ids.deliveryId,
      metadata: { title: course.title, course_version_id: course.version_id, due_on: input.dueOn, learning_mode: mode, groups: input.groupIds.length,
                  targets: people.length, sent: result.sent, failed: result.failed, no_email: result.noEmail },
    });
    return result;
  });
}

/**
 * 配信の受講形式を変える（V07）。動画のない教材を動画にはできない（DB のトリガーでも確かめる）。
 * 途中で変えた場合、テストに進む条件は新しい形式で確かめる（スライドなら全スライド、動画なら最後まで視聴）
 */
export async function setDeliveryMode(
  ctx: DalContext,
  deliveryId: string,
  mode: "slides" | "video",
): Promise<{ ok: true } | { ok: false; error: string }> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{ version_id: string; title: string }>(
      sql`select course_version_id as version_id, title from public.deliveries where id = ${deliveryId} and status in ('scheduled', 'active')`,
    );
    const d = rows[0];
    if (!d) return { ok: false as const, error: "配信が見つかりません（受付を終えた配信は変えられません）" };
    const planNo = mode === "video" ? planDenied(await getMyPlanUsageTx(tx), "video_lesson", "動画での受講") : null;
    if (planNo) return { ok: false as const, error: planNo };
    if (mode === "video" && !(await hasVideo(tx, d.version_id))) {
      return { ok: false as const, error: "この教材には動画がまだありません" };
    }
    const r = await tx.execute(sql`update public.deliveries set learning_mode = ${mode} where id = ${deliveryId}`);
    if (!r.rowCount) return { ok: false as const, error: "変更できませんでした（権限がない可能性があります）" };
    await auditInTx(tx, ctx, {
      action: "delivery.learning_mode",
      targetType: "delivery",
      targetId: deliveryId,
      metadata: { title: d.title, learning_mode: mode },
    });
    return { ok: true as const };
  });
}

/** 手動リマインド：この配信の未修了者に、新しい受講リンク付きで送る */
export async function remindDelivery(
  ctx: DalContext,
  deliveryId: string,
): Promise<SendSummary | QuotaExceeded | { ok: false; error: string }> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  return withDbContext(ctx.db, async (tx) => {
    await tx.execute(sql`select app.lock_mail_quota()`);
    const d = await tx.execute<{ partner_id: string; tenant_id: string; title: string; due_on: string; tenant_name: string }>(sql`
      select d.partner_id, d.tenant_id, d.title, to_char(d.due_on, 'YYYY-MM-DD') as due_on, t.display_name as tenant_name
        from public.deliveries d join public.tenants t on t.id = d.tenant_id
       where d.id = ${deliveryId} and d.status = 'active'`);
    const del = d.rows[0];
    if (!del) return { ok: false as const, error: "リマインドできる配信が見つかりません" };
    const { rows: people } = await tx.execute<Recipient & Record<string, unknown>>(sql`
      select m.id as member_id, m.name, m.email
        from public.enrollments e join public.members m on m.id = e.member_id
       where e.delivery_id = ${deliveryId} and e.status <> 'completed' and m.status <> 'inactive'
       order by m.name`);
    if (people.length === 0) return { ok: false as const, error: "未修了の受講者はいません" };
    const q = await quota(tx);
    const needed = people.filter((p) => p.email).length;
    if (needed > q.remaining) return overQuota(q, needed);
    const ids = { partnerId: del.partner_id, tenantId: del.tenant_id, deliveryId };
    const result = await sendAndLog(tx, ids, "manual_reminder", people, (p, url) =>
      reminderMail(p.email, {
        memberName: p.name, tenantName: del.tenant_name, title: del.title, dueOn: del.due_on, daysLeft: daysUntil(del.due_on), url,
      }),
    );
    await tx.execute(sql`update public.enrollments set last_reminded_at = now()
                          where delivery_id = ${deliveryId} and status <> 'completed'`);
    await auditInTx(tx, ctx, {
      action: "delivery.remind",
      targetType: "delivery",
      targetId: deliveryId,
      metadata: { title: del.title, targets: people.length, sent: result.sent, failed: result.failed, no_email: result.noEmail },
    });
    return result;
  });
}

/**
 * 自動リマインド（定期実行・手動の呼び出しから。ログイン前の処理）。
 * 対象の選び方と上限の確認は DB の app.prepare_auto_reminders() が行う。
 */
export async function runAutoReminders(): Promise<{ sent: number; failed: number }> {
  const limit = mailDailyLimit();
  const tokens = Array.from({ length: Math.min(limit, 1000) }, () => newToken());
  const byHash = new Map(tokens.map((t) => [t.hash, t.raw]));
  const { rows } = await withDbContext({}, (tx) =>
    tx.execute<{
      token_hash: string; to_address: string; member_name: string; tenant_name: string; title: string; due_on: string;
    }>(sql`
      select token_hash, to_address, member_name, tenant_name, title, to_char(due_on, 'YYYY-MM-DD') as due_on
        from app.prepare_auto_reminders(${limit}, array[${sql.join(tokens.map((t) => sql`${t.hash}`), sql`, `)}]::text[])`),
  );
  if (rows.length === 0) return { sent: 0, failed: 0 };
  const results = await sendMailBatch(
    rows.map((r) =>
      reminderMail(r.to_address, {
        memberName: r.member_name, tenantName: r.tenant_name, title: r.title, dueOn: r.due_on,
        daysLeft: daysUntil(r.due_on), url: learnerLinkUrl(byHash.get(r.token_hash)!),
      }),
    ),
  );
  await withDbContext({}, (tx) =>
    tx.execute(sql`select app.record_auto_reminder_results(${JSON.stringify(
      rows.map((r, i) => {
        const x = results[i];
        return { token_hash: r.token_hash, status: x.ok ? "sent" : "failed", provider_id: x.ok ? x.id : null, error: x.ok ? null : x.error };
      }),
    )}::jsonb)`),
  );
  const sent = results.filter((r) => r.ok).length;
  return { sent, failed: results.length - sent };
}

export interface MailLogRow {
  member_name: string | null;
  kind: string;
  to_address: string | null;
  status: string;
  error: string | null;
  created_at: string;
}

/** 配信ごとの送信履歴（会社の管理者だけ。RLS） */
export async function listMailLogs(ctx: DalContext, deliveryId: string): Promise<MailLogRow[]> {
  if (ctx.isOem || !ctx.db.tenantId) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<MailLogRow & Record<string, unknown>>(sql`
      select m.name as member_name, l.kind, l.to_address, l.status, l.error,
             to_char(l.created_at at time zone 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI') as created_at
        from public.mail_logs l left join public.members m on m.id = l.member_id
       where l.delivery_id = ${deliveryId}
       order by l.created_at desc, m.name
       limit 500`),
  );
  return rows;
}

/** 今日、上限のため送れなかった自動リマインドの数（自社分。画面の警告用） */
export async function countSkippedToday(ctx: DalContext): Promise<number> {
  if (ctx.isOem || !ctx.db.tenantId) return 0;
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ n: number }>(sql`
      select count(distinct (delivery_id, member_id))::int as n from public.mail_logs
       where status = 'skipped_quota'
         and created_at >= ((now() at time zone 'Asia/Tokyo')::date)::timestamp at time zone 'Asia/Tokyo'`),
  );
  return Number(rows[0]?.n ?? 0);
}
