/**
 * 証跡（受講記録の証明・実施報告）の発行（T15）。会社の管理者が自社の分だけを発行する（RLS）。
 * 発行時点のデータをスナップショットとして凍結し（evidence_reports.snapshot）、PDF はそこから作る。
 * PDF のハッシュ値（SHA-256）は発行時に1回だけ書き込み、以後は変えられない（DB のトリガー）。
 */
import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { sql } from "drizzle-orm";

import { appBaseUrl } from "@/lib/app-url";
import { withDbContext, type DbTx } from "@/lib/db";
import type { EvidenceFilters, EvidenceSnapshot } from "@/lib/evidence-types";

import { formatJst } from "@/lib/format-jst";

import type { DalContext } from "./context";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function cleanFilters(raw: Partial<Record<keyof EvidenceFilters, unknown>>): EvidenceFilters | null {
  const from = String(raw.from ?? "");
  const to = String(raw.to ?? "");
  if (!DATE.test(from) || !DATE.test(to) || from > to) return null;
  const id = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
  return { from, to, courseId: id(raw.courseId), groupId: id(raw.groupId) };
}

const jpDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return `${y}年${m}月${day}日`;
};

export interface EvidenceOptions {
  courses: { id: string; title: string }[];
  groups: { id: string; name: string }[];
}

/** 絞り込みの選択肢（配信したことのある教材と、グループ） */
export async function getEvidenceOptions(ctx: DalContext): Promise<EvidenceOptions> {
  return withDbContext(ctx.db, async (tx) => {
    const courses = await tx.execute<{ id: string; title: string }>(sql`
      select distinct c.id, c.title from public.deliveries d
        join public.course_versions v on v.id = d.course_version_id join public.courses c on c.id = v.course_id
       where d.status in ('scheduled', 'active', 'closed') order by c.title`);
    const groups = await tx.execute<{ id: string; name: string }>(sql`select id, name from public.groups order by name`);
    return { courses: courses.rows, groups: groups.rows };
  });
}

export interface EvidenceListItem {
  id: string;
  reportNo: string;
  issuedAt: string;
  issuedBy: string;
  periodLabel: string;
  filterLabel: string;
  targets: number;
  completed: number;
  verifyUrl: string;
  hasPdf: boolean;
}

export async function listEvidence(ctx: DalContext): Promise<EvidenceListItem[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ id: string; report_no: string; issued_at: Date; snapshot: EvidenceSnapshot; pdf_sha256: string | null }>(sql`
      select id, report_no, issued_at, snapshot, pdf_sha256 from public.evidence_reports order by issued_at desc limit 50`),
  );
  return rows.map((r) => ({
    id: r.id,
    reportNo: r.report_no,
    issuedAt: formatJst(new Date(r.issued_at)) ?? "",
    issuedBy: r.snapshot.issued_by,
    periodLabel: r.snapshot.period_label,
    filterLabel: [r.snapshot.filter_labels.course, r.snapshot.filter_labels.group].join("・"),
    targets: r.snapshot.summary.targets,
    completed: r.snapshot.summary.completed,
    verifyUrl: r.snapshot.verify_url,
    hasPdf: r.pdf_sha256 !== null,
  }));
}

/** 発行時点のデータを集める（RLS により自社の分だけ） */
async function collect(tx: DbTx, ctx: DalContext, f: EvidenceFilters) {
  const head = await tx.execute<{ company: string; slug: string; pass_rate: number; issuer: string | null }>(sql`
    select t.display_name as company, t.slug, t.pass_rate,
           (select u.name from auth.users u where u.id = ${ctx.db.userId}) as issuer
      from public.tenants t where t.id = app.active_tenant_id()`);
  if (!head.rows[0]) return null;
  const courseLabel = f.courseId
    ? ((await tx.execute<{ title: string }>(sql`select title from public.courses where id = ${f.courseId}`)).rows[0]?.title ?? null)
    : "すべての教材";
  const groupLabel = f.groupId
    ? ((await tx.execute<{ name: string }>(sql`select name from public.groups where id = ${f.groupId}`)).rows[0]?.name ?? null)
    : "すべてのグループ";
  if (courseLabel === null || groupLabel === null) return null;

  // 対象の受講記録：期間内に配信した（中止を除く）配信の受講者。教材・グループ（発行時点の所属）で絞る
  const learners = await tx.execute<{
    enrollment_id: string; delivery_id: string; name: string; department: string | null; course_title: string; version_no: number;
    status: EvidenceSnapshot["learners"][number]["status"]; completed_at: Date | null; score: number | null; passed: boolean | null;
    attempts: number; study_sec: number;
  }>(sql`
    select e.id as enrollment_id, d.id as delivery_id, m.name, m.department, c.title as course_title, v.version_no,
           e.status, e.completed_at, e.score_rate as score, e.passed, e.attempt_count as attempts,
           coalesce((select sum(le.duration_sec) from public.learning_events le
                      where le.enrollment_id = e.id and le.event_type = 'slide_view'), 0)::int as study_sec
      from public.enrollments e
      join public.deliveries d on d.id = e.delivery_id
      join public.course_versions v on v.id = d.course_version_id
      join public.courses c on c.id = v.course_id
      join public.members m on m.id = e.member_id
     where d.status in ('scheduled', 'active', 'closed')
       and (d.distributed_at at time zone 'Asia/Tokyo')::date between ${f.from}::date and ${f.to}::date
       and (${f.courseId}::uuid is null or c.id = ${f.courseId}::uuid)
       and (${f.groupId}::uuid is null or exists (select 1 from public.group_members gm where gm.group_id = ${f.groupId}::uuid and gm.member_id = m.id))
     order by c.title, v.version_no, m.department nulls last, m.name`);
  const deliveryIds = [...new Set(learners.rows.map((r) => r.delivery_id))];
  const idList = deliveryIds.length > 0 ? sql.join(deliveryIds.map((id) => sql`${id}::uuid`), sql`, `) : sql`null::uuid`;

  const deliveries = await tx.execute<{
    id: string; title: string; course_title: string; course_id: string; version_no: number; distributed_at: Date; due_on: string;
    groups: string | null; delivery: number; auto_reminder: number; manual_reminder: number; failed: number; last_reminded_at: Date | null;
  }>(sql`
    select d.id, d.title, c.title as course_title, c.id as course_id, v.version_no, d.distributed_at, d.due_on::text as due_on,
           (select string_agg(g.name, '・' order by g.name) from public.delivery_targets t join public.groups g on g.id = t.group_id
             where t.delivery_id = d.id) as groups,
           (select count(*) from public.mail_logs l where l.delivery_id = d.id and l.kind = 'delivery' and l.status = 'sent')::int as delivery,
           (select count(*) from public.mail_logs l where l.delivery_id = d.id and l.kind = 'auto_reminder' and l.status = 'sent')::int as auto_reminder,
           (select count(*) from public.mail_logs l where l.delivery_id = d.id and l.kind = 'manual_reminder' and l.status = 'sent')::int as manual_reminder,
           (select count(*) from public.mail_logs l where l.delivery_id = d.id and l.status = 'failed')::int as failed,
           (select max(l.created_at) from public.mail_logs l where l.delivery_id = d.id and l.kind in ('auto_reminder', 'manual_reminder') and l.status = 'sent') as last_reminded_at
      from public.deliveries d
      join public.course_versions v on v.id = d.course_version_id join public.courses c on c.id = v.course_id
     where d.id in (${idList})
     order by d.distributed_at`);
  const courseIds = [...new Set(deliveries.rows.map((r) => r.course_id))];
  const cList = courseIds.length > 0 ? sql.join(courseIds.map((id) => sql`${id}::uuid`), sql`, `) : sql`null::uuid`;
  const versions = await tx.execute<{
    course_id: string; title: string; scope: string; version_no: number; status: string; approved_at: Date | null;
    supervision: string; change_note: string; content_sha256: string | null; ta_at: Date | null; ta_by: string | null;
  }>(sql`
    select c.id as course_id, c.title, c.scope, v.version_no, v.status, v.approved_at, v.supervision, v.change_note, v.content_sha256,
           ta.approved_at as ta_at, ta.approved_by_label as ta_by
      from public.courses c join public.course_versions v on v.course_id = c.id
      left join public.tenant_course_approvals ta on ta.course_version_id = v.id and ta.tenant_id = app.active_tenant_id()
     where c.id in (${cList}) and v.status <> 'draft'
     order by c.title, v.version_no`);
  return { head: head.rows[0], courseLabel, groupLabel, learners: learners.rows, deliveries: deliveries.rows, versions: versions.rows };
}

const SCOPE_LABEL: Record<string, string> = { standard: "標準教材", partner: "監修教材", tenant: "自社教材" };
const STATUS_LABEL: Record<string, string> = { approved: "現行", retired: "廃止（改訂済み）" };

function snapshotOf(data: NonNullable<Awaited<ReturnType<typeof collect>>>, f: EvidenceFilters, reportNo: string, issuedAt: Date, verifyUrl: string): EvidenceSnapshot {
  const ls = data.learners;
  const done = ls.filter((l) => l.status === "completed");
  const avg = (xs: number[]) => (xs.length > 0 ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const byDelivery = new Map<string, { targets: number; completed: number }>();
  for (const l of ls) {
    const s = byDelivery.get(l.delivery_id) ?? { targets: 0, completed: 0 };
    s.targets++;
    if (l.status === "completed") s.completed++;
    byDelivery.set(l.delivery_id, s);
  }
  const usedVersions = new Map<string, Set<number>>();
  for (const d of data.deliveries) {
    usedVersions.set(d.course_id, (usedVersions.get(d.course_id) ?? new Set()).add(d.version_no));
  }
  const courses = new Map<string, EvidenceSnapshot["courses"][number]>();
  for (const v of data.versions) {
    const c = courses.get(v.course_id) ?? {
      title: v.title,
      scope_label: SCOPE_LABEL[v.scope] ?? v.scope,
      used_versions: [...(usedVersions.get(v.course_id) ?? [])].sort((a, b) => a - b),
      versions: [],
    };
    c.versions.push({
      no: v.version_no,
      status: STATUS_LABEL[v.status] ?? v.status,
      approved_at: v.approved_at ? (formatJst(new Date(v.approved_at)) ?? null) : null,
      supervision: v.scope === "tenant" ? "—" : v.supervision === "supervised" ? "監修済み" : "監修前",
      change_note: v.change_note || "—",
      content_sha256: v.content_sha256,
      ...(v.scope === "standard"
        ? { company_approval: v.ta_at ? { approved_at: formatJst(new Date(v.ta_at)) ?? "", approved_by: v.ta_by ?? "—" } : null }
        : {}),
    });
    courses.set(v.course_id, c);
  }
  return {
    format: 1,
    report_no: reportNo,
    title: "情報セキュリティ教育 実施記録・受講完了証明書",
    company: data.head.company,
    issued_at: issuedAt.toISOString(),
    issued_by: data.head.issuer ?? "—",
    period_label: `${jpDate(f.from)} 〜 ${jpDate(f.to)}（配信日）`,
    filter_labels: { course: data.courseLabel, group: data.groupLabel },
    pass_rate: data.head.pass_rate,
    verify_url: verifyUrl,
    summary: {
      targets: ls.length,
      completed: done.length,
      passed: done.filter((l) => l.passed).length,
      avg_score: avg(done.map((l) => l.score).filter((x): x is number => x !== null)),
      avg_study_minutes: avg(done.map((l) => Math.round(l.study_sec / 60))),
    },
    courses: [...courses.values()],
    deliveries: data.deliveries.map((d) => ({
      title: d.title,
      course_title: d.course_title,
      version_no: d.version_no,
      distributed_at: formatJst(new Date(d.distributed_at)) ?? "",
      due_on: d.due_on.replace(/-/g, "/"),
      groups: d.groups ?? "—",
      targets: byDelivery.get(d.id)?.targets ?? 0,
      completed: byDelivery.get(d.id)?.completed ?? 0,
      mails: { delivery: d.delivery, auto_reminder: d.auto_reminder, manual_reminder: d.manual_reminder, failed: d.failed },
      last_reminded_at: d.last_reminded_at ? (formatJst(new Date(d.last_reminded_at)) ?? null) : null,
    })),
    learners: ls.map((l) => ({
      name: l.name,
      department: l.department ?? "",
      course_title: l.course_title,
      version_no: l.version_no,
      status: l.status,
      completed_at: l.completed_at ? (formatJst(new Date(l.completed_at)) ?? null) : null,
      score: l.score,
      passed: l.passed,
      attempts: l.attempts,
      study_minutes: Math.round(l.study_sec / 60),
    })),
  };
}

export const MAX_EVIDENCE_LEARNERS = 2000;
/** 同じ人が続けて発行できる数（10分に10件まで） */
const EVIDENCE_BURST = { count: 10, minutes: 10 };

export type IssueResult =
  | { ok: true; id: string; snapshot: EvidenceSnapshot }
  | { ok: false; error: string; status: number };

/** 証跡を発行する（スナップショットを凍結して記録する。PDF のハッシュ値は setPdfHash で書き込む） */
export async function issueEvidence(ctx: DalContext, f: EvidenceFilters): Promise<IssueResult> {
  if (ctx.isOem || !ctx.db.tenantId) return { ok: false, error: "証跡は各社の管理者が発行します", status: 403 };
  try {
    return await withDbContext(ctx.db, async (tx) => {
      // 連続発行の制限（T23）：証跡は削除できない記録なので、誤操作や繰り返しで増えすぎないようにする
      const { rows: recent } = await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from public.evidence_reports
         where issued_by = ${ctx.db.userId} and issued_at > now() - make_interval(mins => ${EVIDENCE_BURST.minutes}::integer)`);
      if (recent[0].n >= EVIDENCE_BURST.count) {
        return { ok: false as const, error: `短時間に続けて発行されています。${EVIDENCE_BURST.minutes}分ほど待ってからお試しください`, status: 429 };
      }
      const data = await collect(tx, ctx, f);
      if (!data) return { ok: false as const, error: "条件の教材・グループが見つかりません", status: 400 };
      if (data.learners.length === 0) return { ok: false as const, error: "条件に合う受講記録がありません（期間・教材・グループを見直してください）", status: 404 };
      if (data.learners.length > MAX_EVIDENCE_LEARNERS) {
        return { ok: false as const, error: `受講記録が多すぎます（${data.learners.length}件）。期間や教材で絞ってください（${MAX_EVIDENCE_LEARNERS}件まで）`, status: 400 };
      }
      const issuedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
      const ymd = (formatJst(issuedAt) ?? "").slice(0, 10).replace(/\D/g, "");
      const { rows: seq } = await tx.execute<{ n: number }>(sql`
        select count(*)::int + 1 as n from public.evidence_reports where issued_at >= date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'`);
      const reportNo = `EV-${data.head.slug.toUpperCase()}-${ymd}-${String(seq[0].n).padStart(3, "0")}`;
      // 検証用の文字列（推測できない64桁）。スナップショットに検証 URL を入れるため、ここで作る
      const token = randomBytes(32).toString("hex");
      const snapshot = snapshotOf(data, f, reportNo, issuedAt, `${appBaseUrl()}/verify/${token}`);
      const body = JSON.stringify(snapshot);
      const { rows: ins } = await tx.execute<{ id: string }>(sql`
        insert into public.evidence_reports (partner_id, tenant_id, report_no, title, filters, snapshot, snapshot_sha256, verify_token, issued_by, issued_at)
        select t.partner_id, t.id, ${reportNo}, ${snapshot.title}, ${JSON.stringify(f)}::jsonb, ${body}::jsonb,
               ${createHash("sha256").update(body, "utf8").digest("hex")}, ${token}, ${ctx.db.userId}, ${issuedAt.toISOString()}::timestamptz
          from public.tenants t where t.id = app.active_tenant_id()
        returning id`);
      if (!ins[0]) return { ok: false as const, error: "証跡を発行する権限がありません", status: 403 };
      return { ok: true as const, id: ins[0].id, snapshot };
    });
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;
    console.error("[evidence] 発行に失敗", code ?? "unknown");
    return { ok: false, error: "証跡を発行できませんでした（編集の権限がない可能性があります）", status: 500 };
  }
}

/** 発行した PDF のハッシュ値を書き込む（1回だけ。以後は DB のトリガーで変えられない） */
export async function setPdfHash(ctx: DalContext, id: string, sha256: string): Promise<boolean> {
  const res = await withDbContext(ctx.db, (tx) =>
    tx.execute(sql`update public.evidence_reports set pdf_sha256 = ${sha256} where id = ${id} and pdf_sha256 is null`),
  );
  return (res.rowCount ?? 0) === 1;
}

/** 発行した PDF の R2 での保存場所（会社ごとのフォルダ・証跡の ID） */
export function evidenceObjectKey(tenantId: string, id: string): string {
  return `evidence/${tenantId}/${id}.pdf`;
}

/** 発行済みの証跡（再ダウンロード用）。スナップショット・発行時の PDF のハッシュ値・会社の ID */
export async function getEvidence(ctx: DalContext, id: string): Promise<{ snapshot: EvidenceSnapshot; pdfSha256: string | null; tenantId: string } | null> {
  if (!UUID.test(id)) return null;
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ snapshot: EvidenceSnapshot; pdf_sha256: string | null; tenant_id: string }>(
      sql`select snapshot, pdf_sha256, tenant_id from public.evidence_reports where id = ${id}`,
    ),
  );
  return rows[0] ? { snapshot: rows[0].snapshot, pdfSha256: rows[0].pdf_sha256, tenantId: rows[0].tenant_id } : null;
}

export interface EvidenceVerification {
  reportNo: string;
  title: string;
  company: string;
  issuedAt: string;
  pdfSha256: string;
  periodLabel: string | null;
  targets: number | null;
  completed: number | null;
}

/** 検証ページ（ログイン不要）：検証用の文字列から、照合に必要な情報だけを読む（個人情報は返さない） */
export async function verifyEvidence(token: string): Promise<EvidenceVerification | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const { rows } = await withDbContext({}, (tx) =>
    tx.execute<{ report_no: string; title: string; company: string; issued_at: Date; pdf_sha256: string; period_label: string | null; target_count: number | null; completed_count: number | null }>(
      sql`select * from app.verify_evidence(${token})`,
    ),
  );
  const r = rows[0];
  if (!r) return null;
  return {
    reportNo: r.report_no,
    title: r.title,
    company: r.company,
    issuedAt: formatJst(new Date(r.issued_at)) ?? "",
    pdfSha256: r.pdf_sha256,
    periodLabel: r.period_label,
    targets: r.target_count,
    completed: r.completed_count,
  };
}
