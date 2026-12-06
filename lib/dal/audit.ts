/**
 * 監査ログ（audit_events）への記録（T23）。だれが・いつ・どの会社で・何をしたかを残す。
 *
 * - 表は追記専用（更新・削除はトリガーと権限で禁止）。RLS により、書けるのは自分の操作を
 *   自分の会社（OEM は自分のパートナー）の分だけ。読めるのは自社の管理者と、OEM の自分の操作
 * - 記録するもの：ログイン、配信・リマインド、教材の承認、証跡の発行・再ダウンロード、会社の開設・管理者の招待・停止と再開、標準教材の提供・提供の取り消し・各社の承認、
 *   社内規定の登録・有効化・取り消し・削除、受講者の CSV 一括登録
 * - metadata には ID・件数・名称だけを入れる。受講者の氏名・メールアドレスなどの個人情報は入れない
 * - 記録に失敗しても操作そのものは止めない（エラーの種類だけをログに出す）。
 *   配信・リマインドは操作と同じトランザクションで書く（auditInTx）
 */
import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { headers } from "next/headers";

import { withDbContext, type DbContext, type DbTx } from "@/lib/db";
import type { DalContext } from "@/lib/dal/context";
import { memberships } from "@/lib/db/schema";
import { pickPrimaryMembership } from "@/lib/membership-priority";

export type AuditAction =
  | "auth.login"
  | "delivery.create"
  | "delivery.remind"
  | "delivery.learning_mode"
  | "course_version.approve"
  | "video.render_request"
  | "evidence.issue"
  | "evidence.download"
  | "policy.upload"
  | "policy.activate"
  | "policy.deactivate"
  | "policy.archive"
  | "members.import"
  | "tenant.create"
  | "tenant.invite"
  | "tenant.suspend"
  | "tenant.resume"
  | "standard_course.provide"
  | "standard_course.withdraw"
  | "standard_course.approve"
  | "phishing.send"
  | "phishing.report_mark";

export interface AuditEntry {
  action: AuditAction;
  targetType?: string;
  targetId?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
}

interface Actor {
  db: DbContext;
  label: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;

/** IP アドレスの形をしているときだけ返す（inet 型に入らない値で記録が失敗しないように） */
function cleanIp(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  return IPV4.test(v) || (v.includes(":") && IPV6.test(v)) ? v : null;
}

/** 接続元の IP アドレス。Vercel が付け直す x-real-ip を先に見る（利用者が書き換えられない） */
export function clientIp(h: Headers): string | null {
  return cleanIp(h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0]);
}

/** リクエストの外（スクリプトなど）では headers() が使えないので、そのときは空にする */
async function requestInfo(): Promise<{
  ip: string | null;
  userAgent: string | null;
}> {
  try {
    const h = await headers();
    return {
      ip: clientIp(h),
      userAgent: h.get("user-agent")?.slice(0, 300) ?? null,
    };
  } catch {
    return { ip: null, userAgent: null };
  }
}

function actorOf(ctx: DalContext): Actor {
  return { db: ctx.db, label: ctx.admin.user.email };
}

function errorCode(e: unknown): string {
  const err = e as { code?: string; cause?: { code?: string } };
  return (
    err?.cause?.code ?? err?.code ?? (e instanceof Error ? e.name : "unknown")
  );
}

async function insert(
  tx: DbTx,
  actor: Actor,
  entry: AuditEntry,
  info: { ip: string | null; userAgent: string | null },
) {
  // 会社の操作は会社（とその所属パートナー）に、OEM の操作はパートナーに結びつける
  const scope = actor.db.tenantId
    ? sql`select t.partner_id, t.id from public.tenants t where t.id = app.active_tenant_id()`
    : sql`select app.active_partner_id(), null::uuid`;
  await tx.execute(sql`
    insert into public.audit_events (actor_user_id, actor_label, partner_id, tenant_id, action, target_type, target_id, metadata, ip, user_agent)
    select ${actor.db.userId ?? null}::uuid, ${actor.label}, s.partner_id, s.tenant_id, ${entry.action},
           ${entry.targetType ?? null}, ${entry.targetId ?? null}, ${JSON.stringify(entry.metadata ?? {})}::jsonb,
           ${info.ip}::inet, ${info.userAgent}
      from (${scope}) as s(partner_id, tenant_id)`);
}

/**
 * 操作と同じトランザクションで記録する（操作が取り消されたら記録も残らない）。
 * 記録だけが失敗したときは、セーブポイントまで戻して操作は続ける（メールを送った後に配信が消えないように）
 */
export async function auditInTx(
  tx: DbTx,
  ctx: DalContext,
  entry: AuditEntry,
): Promise<void> {
  const info = await requestInfo();
  try {
    await tx.transaction((sp) => insert(sp, actorOf(ctx), entry, info));
  } catch (e) {
    console.error(`[audit] ${entry.action} の記録に失敗`, errorCode(e));
  }
}

/** 操作の後に記録する。失敗しても例外を出さない */
export async function recordAudit(
  ctx: DalContext,
  entry: AuditEntry,
): Promise<void> {
  await recordAuditAs(actorOf(ctx), entry);
}

/** ログインのように DalContext がまだないとき用 */
export async function recordAuditAs(
  actor: Actor,
  entry: AuditEntry,
): Promise<void> {
  try {
    const info =
      actor.ip !== undefined
        ? {
            ip: cleanIp(actor.ip),
            userAgent: actor.userAgent?.slice(0, 300) ?? null,
          }
        : await requestInfo();
    await withDbContext(actor.db, (tx) => insert(tx, actor, entry, info));
  } catch (e) {
    console.error(`[audit] ${entry.action} の記録に失敗`, errorCode(e));
  }
}

/**
 * ログインの記録。Better Auth がセッションを作った直後に呼ぶ（lib/auth.ts）。
 * 管理画面と同じ優先順で所属を1つ選び、その会社（OEM はパートナー）の記録にする。所属がなければ記録しない
 */
export async function recordLogin(s: {
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<void> {
  try {
    const rows = await withDbContext({ userId: s.userId }, (tx) =>
      tx
        .select({
          role: memberships.role,
          tenantId: memberships.tenantId,
          partnerId: memberships.partnerId,
        })
        .from(memberships)
        .where(
          and(
            eq(memberships.userId, s.userId),
            eq(memberships.status, "active"),
          ),
        ),
    );
    const m = pickPrimaryMembership(rows);
    if (!m) return;
    const isPartner = m.role.startsWith("partner_");
    const { rows: u } = await withDbContext({ userId: s.userId }, (tx) =>
      tx.execute<{ email: string }>(
        sql`select email from auth.users where id = ${s.userId}`,
      ),
    );
    await recordAuditAs(
      {
        db: isPartner
          ? { userId: s.userId, partnerId: m.partnerId }
          : { userId: s.userId, tenantId: m.tenantId },
        label: u[0]?.email ?? null,
        ip: s.ipAddress ?? null,
        userAgent: s.userAgent ?? null,
      },
      {
        action: "auth.login",
        targetType: "user",
        targetId: s.userId,
        metadata: { role: m.role },
      },
    );
  } catch (e) {
    console.error("[audit] auth.login の記録に失敗", errorCode(e));
  }
}
