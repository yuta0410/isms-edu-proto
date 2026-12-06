/**
 * 新規テナント開設・管理者の招待・会社の状態（OEM の顧客・アカウント管理）。0020。
 * できるのは運営（パートナーの管理者 partner_owner）だけ。アプリでも確かめるが、本当の確認は DB
 * （tenants の RLS と app.invite_tenant_admin・app.partner_tenant_admins の中の app.is_partner_owner）。
 * 会社の削除は画面では行わない（npm run ops:tenant:purge）。
 */
import "server-only";

import { generateRandomString } from "better-auth/crypto";
import { sql } from "drizzle-orm";

import { appBaseUrl } from "@/lib/app-url";
import { recordAudit } from "@/lib/dal/audit";
import { withDbContext, type DbTx } from "@/lib/db";
import { maskAddress, sendMail, type MailMessage, type MailResult } from "@/lib/email/send";
import { invitationMail } from "@/lib/email/templates";
import {
  type AdminInput,
  INVITE_EXPIRES_HOURS,
  type NewTenantInput,
  validateAdmin,
  validateNewTenant,
} from "@/lib/tenant-onboarding";

import type { DalContext } from "./context";
import { OPERATOR_LABEL } from "@/lib/brand";

export type Mailer = (msg: MailMessage) => Promise<MailResult>;

export interface TenantAdminRow {
  tenantId: string;
  userId: string;
  name: string;
  email: string;
  role: "tenant_owner" | "tenant_admin";
  /** パスワードを設定済み（招待を受けた）か */
  hasPassword: boolean;
  invitedAt: string | null;
}

export interface InviteResult {
  /** 伏せたアドレス（画面・ログ用） */
  to: string;
  sent: boolean;
  error?: string;
}

const NOT_OWNER = "この操作は運営（パートナーの管理者）だけが行えます";

export const isPartnerOwner = (ctx: DalContext) => ctx.isOem && ctx.admin.role === "partner_owner";

/** DB のエラーの種類とメッセージ（drizzle が包んだ元のエラーも見る） */
function pgError(e: unknown): { code: string; message: string } {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  return { code: err?.cause?.code ?? err?.code ?? "", message: `${err?.cause?.message ?? ""} ${err?.message ?? ""}` };
}

function inviteErrorText(e: unknown): string {
  const { code, message } = pgError(e);
  if (message.includes("invite_email_in_use")) return "このメールアドレスは、運営または別の会社のアカウントで使われています";
  if (message.includes("invite_bad_email")) return "メールアドレスの形が正しくありません";
  if (message.includes("invite_bad_name")) return "管理者の氏名を入れてください";
  if (message.includes("invite_no_tenant")) return "対象の会社が見つかりません";
  if (code === "42501") return NOT_OWNER;
  return "招待の登録に失敗しました";
}

/** 担当の会社の管理者と、招待の状況（運営だけ。ほかの人には空） */
export async function listTenantAdmins(ctx: DalContext): Promise<TenantAdminRow[]> {
  if (!isPartnerOwner(ctx)) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ tenant_id: string; user_id: string; name: string; email: string; role: TenantAdminRow["role"]; has_password: boolean; invited_at: string | null }>(
      sql`select tenant_id, user_id, name, email, role, has_password, invited_at::text from app.partner_tenant_admins()`,
    ),
  );
  return rows.map((r) => ({
    tenantId: r.tenant_id, userId: r.user_id, name: r.name, email: r.email, role: r.role, hasPassword: r.has_password, invitedAt: r.invited_at,
  }));
}

/** 担当の会社の識別名（重複の確認と案づくり用。削除済みも含む：DB の一意の決まりに含まれるため） */
export async function listTakenSlugs(ctx: DalContext): Promise<string[]> {
  if (!ctx.isOem) return [];
  const { rows } = await withDbContext(ctx.db, (tx) => tx.execute<{ slug: string }>(sql`select slug from public.tenants`));
  return rows.map((r) => r.slug);
}

async function registerInvite(tx: DbTx, tenantId: string, a: AdminInput): Promise<{ token: string; created: boolean }> {
  const token = generateRandomString(32, "a-z", "A-Z", "0-9");
  const { rows } = await tx.execute<{ created: boolean }>(
    sql`select created from app.invite_tenant_admin(${tenantId}::uuid, ${a.email.trim()}, ${a.name.trim()}, ${a.role}, ${token}, ${INVITE_EXPIRES_HOURS})`,
  );
  return { token, created: rows[0]?.created ?? false };
}

async function sendInvite(send: Mailer, email: string, tenantName: string, token: string): Promise<InviteResult> {
  const to = maskAddress(email.trim().toLowerCase());
  try {
    const url = `${appBaseUrl()}/reset-password?token=${token}`;
    const r = await send(invitationMail(email.trim().toLowerCase(), { tenantName, inviterLabel: OPERATOR_LABEL, url, expiresHours: INVITE_EXPIRES_HOURS }));
    return { to, sent: r.id !== null };
  } catch (e) {
    console.error(`[tenant] 招待メールの送信に失敗 to=${to}`, e instanceof Error ? e.message : e);
    return { to, sent: false, error: "招待メールを送れませんでした。あとで「招待を送り直す」から送ってください" };
  }
}

export type CreateTenantResult =
  | { ok: true; tenantId: string; slug: string; invites: InviteResult[] }
  | { ok: false; errors: string[] };

/**
 * 会社を開設する：会社の作成（プランの割り当て）と管理者の招待を1つのトランザクションで行い、
 * 確定してから招待メールを送る（メールが送れなくても会社と招待は残り、画面から送り直せる）
 */
export async function createTenant(ctx: DalContext, input: NewTenantInput, send: Mailer = sendMail): Promise<CreateTenantResult> {
  if (!isPartnerOwner(ctx)) return { ok: false, errors: [NOT_OWNER] };
  const errors = validateNewTenant(input);
  if (errors.length) return { ok: false, errors };
  const name = input.name.trim();
  let created: { id: string; tokens: { a: AdminInput; token: string }[] };
  try {
    created = await withDbContext(ctx.db, async (tx) => {
      const { rows: dup } = await tx.execute<{ slug: string; display_name: string }>(
        sql`select slug, display_name from public.tenants
             where partner_id = app.active_partner_id() and (slug = ${input.slug} or (lower(display_name) = lower(${name}) and status <> 'deleted'))`,
      );
      const dupErrors: string[] = [];
      if (dup.some((d) => d.display_name.toLowerCase() === name.toLowerCase())) dupErrors.push(`会社名「${name}」はすでに登録されています`);
      if (dup.some((d) => d.slug === input.slug)) dupErrors.push(`識別名「${input.slug}」はすでに使われています`);
      if (dupErrors.length) throw new DuplicateError(dupErrors);

      const { rows } = await tx.execute<{ id: string }>(sql`
        insert into public.tenants (partner_id, slug, display_name, plan_code, status, contract_started_on, contract_renewal_on, note)
        values (app.active_partner_id(), ${input.slug}, ${name}, ${input.plan}, 'active', (now() at time zone 'Asia/Tokyo')::date,
                ${input.renewalOn || null}::date, ${input.note.trim() || null})
        returning id`);
      const id = rows[0].id;
      const tokens: { a: AdminInput; token: string }[] = [];
      for (const a of input.admins) tokens.push({ a, token: (await registerInvite(tx, id, a)).token });
      return { id, tokens };
    });
  } catch (e) {
    if (e instanceof DuplicateError) return { ok: false, errors: e.errors };
    const { code } = pgError(e);
    if (code === "23505" && !pgError(e).message.includes("invite_")) return { ok: false, errors: [`識別名「${input.slug}」はすでに使われています`] };
    if (code === "42501" && !pgError(e).message.includes("invite_")) return { ok: false, errors: [NOT_OWNER] };
    const text = inviteErrorText(e);
    if (text === "招待の登録に失敗しました") console.error("[tenant] 開設に失敗", code);
    return { ok: false, errors: [text] };
  }

  const invites: InviteResult[] = [];
  for (const { a, token } of created.tokens) invites.push(await sendInvite(send, a.email, name, token));
  await recordAudit(ctx, {
    action: "tenant.create",
    targetType: "tenant",
    targetId: created.id,
    metadata: { slug: input.slug, plan: input.plan, admins: input.admins.length, mails_sent: invites.filter((i) => i.sent).length },
  });
  for (const [i, { a }] of created.tokens.entries()) {
    await recordAudit(ctx, {
      action: "tenant.invite",
      targetType: "tenant",
      targetId: created.id,
      metadata: { role: a.role, resend: false, sent: invites[i].sent },
    });
  }
  return { ok: true, tenantId: created.id, slug: input.slug, invites };
}

class DuplicateError extends Error {
  constructor(public errors: string[]) {
    super("duplicate");
  }
}

/** 管理者を追加で招待する、または招待を送り直す（前のリンクは使えなくなる） */
export async function inviteTenantAdmin(
  ctx: DalContext,
  tenantId: string,
  a: AdminInput,
  opts: { resend?: boolean } = {},
  send: Mailer = sendMail,
): Promise<{ ok: boolean; error?: string; invite?: InviteResult }> {
  if (!isPartnerOwner(ctx)) return { ok: false, error: NOT_OWNER };
  const invalid = validateAdmin(a);
  if (invalid) return { ok: false, error: invalid };
  let reg: { token: string; tenantName: string };
  try {
    reg = await withDbContext(ctx.db, async (tx) => {
      const { rows } = await tx.execute<{ display_name: string; status: string }>(
        sql`select display_name, status from public.tenants where id = ${tenantId}::uuid`,
      );
      if (!rows[0] || rows[0].status === "deleted") throw new Error("invite_no_tenant");
      const { token } = await registerInvite(tx, tenantId, a);
      return { token, tenantName: rows[0].display_name };
    });
  } catch (e) {
    return { ok: false, error: inviteErrorText(e) };
  }
  const invite = await sendInvite(send, a.email, reg.tenantName, reg.token);
  await recordAudit(ctx, {
    action: "tenant.invite",
    targetType: "tenant",
    targetId: tenantId,
    metadata: { role: a.role, resend: Boolean(opts.resend), sent: invite.sent },
  });
  return { ok: true, invite };
}

/** 会社の状態を切り替える（稼働中 ⇄ 停止中）。停止中は、その会社の管理者と受講者が使えない */
export async function setTenantStatus(ctx: DalContext, tenantId: string, status: "active" | "suspended"): Promise<{ ok: boolean; error?: string }> {
  if (!isPartnerOwner(ctx)) return { ok: false, error: NOT_OWNER };
  const res = await withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{ status: string }>(sql`select status from public.tenants where id = ${tenantId}::uuid for update`);
    const prev = rows[0]?.status;
    if (!prev || !["trial", "active", "suspended"].includes(prev) || prev === status) return null;
    const upd = await tx.execute(sql`update public.tenants set status = ${status}, updated_at = now() where id = ${tenantId}::uuid returning id`);
    return upd.rows.length ? { prev } : null;
  }).catch((e: unknown) => {
    console.error("[tenant] 状態の変更に失敗", pgError(e).code);
    return undefined;
  });
  if (res === undefined) return { ok: false, error: "状態を変えられませんでした" };
  if (res === null) return { ok: false, error: "対象の会社が見つからないか、すでにその状態です" };
  await recordAudit(ctx, {
    action: status === "suspended" ? "tenant.suspend" : "tenant.resume",
    targetType: "tenant",
    targetId: tenantId,
    metadata: { from: res.prev, to: status },
  });
  return { ok: true };
}

/** ログインを断るか（会社の所属しかなく、その会社が停止中）。lib/auth.ts のセッション作成の前に呼ぶ */
export async function isLoginBlocked(userId: string): Promise<boolean> {
  const { rows } = await withDbContext({ userId }, (tx) => tx.execute<{ blocked: boolean }>(sql`select app.login_blocked() as blocked`));
  return rows[0]?.blocked === true;
}
