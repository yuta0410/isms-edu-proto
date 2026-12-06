/**
 * 標的型攻撃メール訓練（0022）。会社の管理者が訓練を作り、自社の受講者に送り、開いた・報告したを記録・集計する。
 * - 見られるのは自社の管理者だけ（RLS）。OEM は会社ごとの集計（phishingByTenant）だけ
 * - 送り先は DB の関数（app.phishing_prepare_send）が、自社の有効な受講者でメールアドレスがある人だけに絞る
 * - 訓練用リンクの先（ログインなし）は openTraining。鍵はここで作り、DB にはハッシュだけを渡す
 */
import "server-only";

import { sql } from "drizzle-orm";

import { appBaseUrl } from "@/lib/app-url";
import { withDbContext } from "@/lib/db";
import { mailDailyLimit, sendMailBatch, type BatchResult, type MailMessage } from "@/lib/email/send";
import { hashToken, isTokenShape, newToken } from "@/lib/learner/tokens";
import { buildTrainingMail, checkContent, type ContentInput, type Difficulty, type SenderKind } from "@/lib/phishing/content";

import { auditInTx, recordAudit } from "./audit";
import type { DalContext } from "./context";

const EDIT_ROLES = ["tenant_owner", "tenant_admin"];

function denied(ctx: DalContext, write: boolean): string | null {
  if (ctx.isOem || !ctx.db.tenantId) return "標的型メール訓練は各社の管理者が行います";
  if (write && !EDIT_ROLES.includes(ctx.admin.role ?? "")) return "閲覧のみの権限では操作できません";
  return null;
}

function pgCode(e: unknown): { code?: string; hint?: string; message?: string } {
  const x = e as { code?: string; hint?: string; message?: string; cause?: { code?: string; hint?: string; message?: string } };
  return x?.cause?.code ? x.cause : x;
}

/** DB が返した日本語の理由（P0001・42501・22023）はそのまま画面に出す。それ以外は一般的な文 */
function errorText(e: unknown, fallback: string): string {
  const c = pgCode(e);
  if (c.code && ["P0001", "42501", "22023"].includes(c.code) && c.message && /[ぁ-んァ-ン一-龥]/.test(c.message)) return c.message;
  console.error("[phishing]", fallback, c.code ?? (e instanceof Error ? e.name : "unknown"));
  return fallback;
}

export const trainingUrl = (raw: string) => `${appBaseUrl()}/c/${raw}`;
export const reportUrl = (raw: string) => `${appBaseUrl()}/c/${raw}/report`;

export interface CampaignSummary {
  id: string;
  title: string;
  theme: string;
  difficulty: Difficulty;
  senderKind: SenderKind;
  status: "draft" | "sent";
  source: "ai" | "manual";
  createdAt: Date;
  sentAt: Date | null;
  sent: number;
  failed: number;
  clicked: number;
  reported: number;
}

export interface CampaignDetail extends CampaignSummary {
  senderName: string;
  subject: string;
  body: string;
  hints: string[];
  reportGuide: string;
}

export interface TargetRow {
  id: string;
  memberId: string;
  name: string;
  department: string | null;
  sendStatus: "pending" | "sent" | "failed";
  sendError: string | null;
  sentAt: Date | null;
  clickedAt: Date | null;
  clickCount: number;
  reportLinkAt: Date | null;
  reportedAt: Date | null;
}

type CampaignRow = {
  id: string; title: string; theme: string; difficulty: Difficulty; sender_kind: SenderKind; status: "draft" | "sent";
  source: "ai" | "manual"; created_at: Date; sent_at: Date | null; sent: number; failed: number; clicked: number; reported: number;
  sender_name: string; subject: string; body: string; hints: string[]; report_guide: string | null;
};

const toSummary = (r: CampaignRow): CampaignSummary => ({
  id: r.id, title: r.title, theme: r.theme, difficulty: r.difficulty, senderKind: r.sender_kind, status: r.status, source: r.source,
  createdAt: new Date(r.created_at), sentAt: r.sent_at ? new Date(r.sent_at) : null,
  sent: Number(r.sent), failed: Number(r.failed), clicked: Number(r.clicked), reported: Number(r.reported),
});

const CAMPAIGN_SELECT = sql`
  select c.id, c.title, c.theme, c.difficulty, c.sender_kind, c.status, c.source, c.created_at, c.sent_at,
         c.sender_name, c.subject, c.body, c.hints, c.report_guide,
         count(t.id) filter (where t.send_status = 'sent')::int as sent,
         count(t.id) filter (where t.send_status = 'failed')::int as failed,
         count(t.id) filter (where t.send_status = 'sent' and t.clicked_at is not null)::int as clicked,
         count(t.id) filter (where t.send_status = 'sent' and (t.reported_at is not null or t.report_link_at is not null))::int as reported
    from public.phishing_campaigns c left join public.phishing_targets t on t.campaign_id = c.id`;

/** 自社の訓練の一覧（新しい順） */
export async function listCampaigns(ctx: DalContext): Promise<CampaignSummary[]> {
  if (denied(ctx, false)) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<CampaignRow>(sql`${CAMPAIGN_SELECT} group by c.id order by c.created_at desc`),
  );
  return rows.map(toSummary);
}

/** 訓練の中身と宛先ごとの結果（自社の訓練だけ。ほかは null） */
export async function getCampaign(ctx: DalContext, id: string): Promise<{ campaign: CampaignDetail; targets: TargetRow[] } | null> {
  if (denied(ctx, false) || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<CampaignRow>(sql`${CAMPAIGN_SELECT} where c.id = ${id} group by c.id`);
    if (!rows[0]) return null;
    const r = rows[0];
    const t = await tx.execute<{
      id: string; member_id: string; name: string; department: string | null; send_status: TargetRow["sendStatus"]; send_error: string | null;
      sent_at: Date | null; clicked_at: Date | null; click_count: number; report_link_at: Date | null; reported_at: Date | null;
    }>(sql`
      select t.id, t.member_id, m.name, m.department, t.send_status, t.send_error, t.sent_at, t.clicked_at, t.click_count,
             t.report_link_at, t.reported_at
        from public.phishing_targets t join public.members m on m.id = t.member_id
       where t.campaign_id = ${id}
       order by m.department nulls last, m.name`);
    const d = (v: Date | null) => (v ? new Date(v) : null);
    return {
      campaign: {
        ...toSummary(r),
        senderName: r.sender_name, subject: r.subject, body: r.body,
        hints: Array.isArray(r.hints) ? r.hints : [], reportGuide: r.report_guide ?? "",
      },
      targets: t.rows.map((x) => ({
        id: x.id, memberId: x.member_id, name: x.name, department: x.department, sendStatus: x.send_status, sendError: x.send_error,
        sentAt: d(x.sent_at), clickedAt: d(x.clicked_at), clickCount: Number(x.click_count), reportLinkAt: d(x.report_link_at), reportedAt: d(x.reported_at),
      })),
    };
  });
}

export type SaveInput = ContentInput & { source: "ai" | "manual" };

/** 下書きを作る・直す。文面の決まり（実在の名前・URL など）を確かめてから保存する */
export async function saveCampaign(ctx: DalContext, input: SaveInput, id?: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const d = denied(ctx, true);
  if (d) return { ok: false, error: d };
  const problems = checkContent(input);
  if (problems.length) return { ok: false, error: problems.join("\n") };
  const hints = JSON.stringify(input.hints.map((h) => h.trim()));
  const guide = input.reportGuide.trim() || null;
  try {
    const out = await withDbContext(ctx.db, async (tx) => {
      if (id) {
        const { rows } = await tx.execute<{ id: string }>(sql`
          update public.phishing_campaigns
             set title = ${input.title.trim()}, theme = ${input.theme.trim()}, difficulty = ${input.difficulty},
                 sender_kind = ${input.senderKind}, sender_name = ${input.senderName.trim()}, subject = ${input.subject.trim()},
                 body = ${input.body}, hints = ${hints}::jsonb, report_guide = ${guide}, source = ${input.source}
           where id = ${id} and status = 'draft' returning id`);
        return rows[0]?.id ?? null;
      }
      const { rows } = await tx.execute<{ id: string }>(sql`
        insert into public.phishing_campaigns (partner_id, tenant_id, title, theme, difficulty, sender_kind, sender_name, subject, body,
                                               hints, report_guide, source, created_by)
        select t.partner_id, t.id, ${input.title.trim()}, ${input.theme.trim()}, ${input.difficulty}, ${input.senderKind},
               ${input.senderName.trim()}, ${input.subject.trim()}, ${input.body}, ${hints}::jsonb, ${guide}, ${input.source}, ${ctx.db.userId}
          from public.tenants t where t.id = ${ctx.db.tenantId}
        returning id`);
      return rows[0]?.id ?? null;
    });
    return out ? { ok: true, id: out } : { ok: false, error: "下書きが見つかりません（送信済みの訓練は直せません）" };
  } catch (e) {
    return { ok: false, error: errorText(e, "保存できませんでした。時間をおいてもう一度お試しください") };
  }
}

/** 下書きを消す（送った訓練は消せない） */
export async function deleteCampaign(ctx: DalContext, id: string): Promise<{ ok: boolean; error?: string }> {
  const d = denied(ctx, true);
  if (d) return { ok: false, error: d };
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ id: string }>(sql`delete from public.phishing_campaigns where id = ${id} and status = 'draft' returning id`),
    );
    return rows[0] ? { ok: true } : { ok: false, error: "下書きが見つかりません" };
  } catch (e) {
    return { ok: false, error: errorText(e, "削除できませんでした") };
  }
}

export type MailSender = (msgs: MailMessage[]) => Promise<BatchResult[]>;

/**
 * 訓練メールを送る（今すぐ）。宛先はグループと個別の受講者から決め、自社の有効な受講者でメールアドレスがある人だけにする。
 * DB の関数で宛先を確定 → 1人ずつの鍵でメールを作る → 送る → 結果を残す、を1つのトランザクションで行う。
 * send は自動テスト用の差し替え口（本番では渡さない）
 */
export async function sendCampaign(
  ctx: DalContext,
  id: string,
  pick: { groupIds: string[]; memberIds: string[]; noticeConfirmed: boolean },
  send: MailSender = sendMailBatch,
): Promise<{ ok: true; sent: number; failed: number; skipped: number } | { ok: false; error: string }> {
  const d = denied(ctx, true);
  if (d) return { ok: false, error: d };
  // 訓練を実施することがあると社員に事前に周知したことの確認（画面のチェック）がないと送らない
  if (pick.noticeConfirmed !== true) return { ok: false, error: "送る前に、社員への事前の周知を確かめてチェックしてください" };
  try {
    return await withDbContext(ctx.db, async (tx) => {
      const { rows: camp } = await tx.execute<{ sender_name: string; subject: string; body: string; report_guide: string | null; title: string }>(
        sql`select sender_name, subject, body, report_guide, title from public.phishing_campaigns where id = ${id} and status = 'draft'`,
      );
      if (!camp[0]) return { ok: false as const, error: "下書きの訓練が見つかりません（送信済みの訓練はもう一度送れません）" };
      // 選んだグループの人と個別の人（RLS で自社の分だけ）。無効の人・メールアドレスのない人は送らない
      const groupIds = pick.groupIds.filter((g) => /^[0-9a-f-]{36}$/i.test(g));
      const memberIds = pick.memberIds.filter((m) => /^[0-9a-f-]{36}$/i.test(m));
      const { rows: people } = await tx.execute<{ id: string; ok: boolean }>(sql`
        select m.id, (m.status <> 'inactive' and m.email is not null and btrim(m.email) <> '') as ok
          from public.members m
         where m.id = any(${`{${memberIds.join(",")}}`}::uuid[])
            or m.id in (select gm.member_id from public.group_members gm where gm.group_id = any(${`{${groupIds.join(",")}}`}::uuid[]))`);
      const targets = people.filter((p) => p.ok).map((p) => p.id);
      const skipped = people.length - targets.length;
      if (targets.length === 0) return { ok: false as const, error: "送れる相手がいません（有効な受講者で、メールアドレスがある人を選んでください）" };
      const tokens = targets.map(() => newToken());
      const { rows: prepared } = await tx.execute<{ target_id: string; member_id: string; to_address: string; token_hash: string }>(sql`
        select * from app.phishing_prepare_send(${id}, ${`{${targets.join(",")}}`}::uuid[],
                                                ${`{${tokens.map((t) => t.hash).join(",")}}`}::text[], ${mailDailyLimit()})`);
      const c = camp[0];
      const msgs = prepared.map((p) => {
        const raw = tokens.find((t) => t.hash === p.token_hash)!.raw;
        const m = buildTrainingMail(
          { senderName: c.sender_name, subject: c.subject, body: c.body, reportGuide: c.report_guide ?? "" },
          p.to_address,
          { link: trainingUrl(raw), report: reportUrl(raw) },
        );
        return { to: m.to, subject: m.subject, text: m.text, html: m.html, fromName: m.fromName } satisfies MailMessage;
      });
      const results = await send(msgs);
      const payload = prepared.map((p, i) => {
        const r = results[i] ?? { ok: false as const, error: "送信の結果が分かりません" };
        return r.ok ? { target_id: p.target_id, ok: true, provider_id: r.id } : { target_id: p.target_id, ok: false, error: r.error };
      });
      const { rows: done } = await tx.execute<{ sent: number; failed: number }>(
        sql`select * from app.phishing_finish_send(${id}, ${JSON.stringify(payload)}::jsonb)`,
      );
      // 送信履歴（1日の送信の上限に数える）
      for (const [i, p] of prepared.entries()) {
        const r = results[i];
        await tx.execute(sql`
          insert into public.mail_logs (partner_id, tenant_id, member_id, kind, to_address, provider_id, status, error)
          select t.partner_id, t.id, ${p.member_id}, 'phishing', ${p.to_address}, ${r?.ok ? r.id : null},
                 ${r?.ok ? "sent" : "failed"}, ${r?.ok ? null : (r?.error ?? "送信の結果が分かりません")}
            from public.tenants t where t.id = ${ctx.db.tenantId}`);
      }
      await auditInTx(tx, ctx, {
        action: "phishing.send",
        targetType: "phishing_campaign",
        targetId: id,
        metadata: { sent: Number(done[0]?.sent ?? 0), failed: Number(done[0]?.failed ?? 0), skipped, notice_confirmed: true },
      });
      return { ok: true as const, sent: Number(done[0]?.sent ?? 0), failed: Number(done[0]?.failed ?? 0), skipped };
    });
  } catch (e) {
    return { ok: false, error: errorText(e, "送信できませんでした。時間をおいてもう一度お試しください") };
  }
}

/** 管理者が「報告済み」を記録する・取り消す */
export async function setReported(ctx: DalContext, targetId: string, reported: boolean): Promise<{ ok: true; reportedAt: Date | null } | { ok: false; error: string }> {
  const d = denied(ctx, true);
  if (d) return { ok: false, error: d };
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ v: Date | null }>(sql`select app.phishing_set_reported(${targetId}, ${reported}) as v`),
    );
    await recordAudit(ctx, { action: "phishing.report_mark", targetType: "phishing_target", targetId, metadata: { reported } });
    return { ok: true, reportedAt: rows[0]?.v ? new Date(rows[0].v) : null };
  } catch (e) {
    return { ok: false, error: errorText(e, "記録できませんでした") };
  }
}

/** AI の生成を始めてよいか（プラン・月の回数・短時間の回数）。よければ null、だめなら理由 */
export async function phishingAiDenied(ctx: DalContext, limits: { monthly: number; burst: number; burstMinutes: number }): Promise<string | null> {
  const d = denied(ctx, true);
  if (d) return d;
  try {
    await withDbContext(ctx.db, (tx) => tx.execute(sql`select app.phishing_ai_check(${limits.monthly}, ${limits.burst}, ${limits.burstMinutes})`));
    return null;
  } catch (e) {
    return errorText(e, "生成を始められませんでした");
  }
}

export interface TenantPhishingRow {
  tenantId: string;
  tenantName: string;
  campaigns: number;
  /** 送った人数が5人未満の会社は null（個人が分からないように） */
  sent: number | null;
  clicked: number | null;
  reported: number | null;
}

/** OEM：会社ごとの集計だけ（受講者個人は出さない） */
export async function phishingByTenant(ctx: DalContext): Promise<TenantPhishingRow[]> {
  if (!ctx.isOem) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ tenant_id: string; tenant_name: string; campaigns: number; sent: number | null; clicked: number | null; reported: number | null }>(
      sql`select * from app.phishing_by_tenant()`,
    ),
  );
  const n = (v: number | null) => (v === null ? null : Number(v));
  return rows.map((r) => ({ tenantId: r.tenant_id, tenantName: r.tenant_name, campaigns: Number(r.campaigns), sent: n(r.sent), clicked: n(r.clicked), reported: n(r.reported) }));
}

export interface TrainingPage {
  tenantName: string;
  theme: string;
  difficulty: string;
  senderKind: SenderKind;
  senderName: string;
  subject: string;
  hints: string[];
  reportGuide: string;
}

/**
 * 訓練用リンク・報告用リンクの先（ログインなし）。kind が 'view' なら記録しない。
 * 鍵の形でない・見つからないときは null
 */
export async function openTraining(raw: string, kind: "click" | "report_link" | "view"): Promise<TrainingPage | null> {
  if (!isTokenShape(raw)) return null;
  const { rows } = await withDbContext({}, (tx) =>
    tx.execute<{ tenant_name: string; theme: string; difficulty: string; sender_kind: SenderKind; sender_name: string; subject: string; hints: string[]; report_guide: string | null }>(
      sql`select * from app.phishing_open(${hashToken(raw)}, ${kind})`,
    ),
  );
  const r = rows[0];
  if (!r) return null;
  return {
    tenantName: r.tenant_name, theme: r.theme, difficulty: r.difficulty, senderKind: r.sender_kind, senderName: r.sender_name,
    subject: r.subject, hints: Array.isArray(r.hints) ? r.hints : [], reportGuide: r.report_guide ?? "",
  };
}
