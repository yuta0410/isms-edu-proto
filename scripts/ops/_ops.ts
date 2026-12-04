/**
 * 運営用スクリプトの共通部品。DB の所有者ロール（DATABASE_URL_UNPOOLED）で直接操作する。
 * 運営（プラットフォーム管理者）向けの画面と RLS ポリシーはまだないため、
 * モニター期間はこのスクリプトで手動運用する（IMPLEMENTATION_TASKS.md T03）。
 */
import { generateRandomString, hashPassword } from "better-auth/crypto";
import { Client } from "pg";

import { describe, ownerUrl } from "../db/_env";

export async function connectOwner(): Promise<Client> {
  const url = ownerUrl();
  console.log(`接続先：${describe(url)}`);
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

/** 引数（--name value 形式）を読む */
export function readArgs(argv = process.argv.slice(2)): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[a.slice(2)] = next;
      i++;
    } else out[a.slice(2)] = true;
  }
  return out;
}

export function appBaseUrl(): string {
  return (process.env.APP_BASE_URL || process.env.BETTER_AUTH_URL || "http://localhost:3000").replace(/\/$/, "");
}

/** メールアドレスでユーザーを探し、なければ作る（メールは確認済み扱い：招待で本人に届くため） */
export async function ensureUser(db: Client, email: string, name: string): Promise<{ id: string; created: boolean }> {
  const found = await db.query<{ id: string }>("select id from auth.users where lower(email) = lower($1)", [email]);
  if (found.rows[0]) return { id: found.rows[0].id, created: false };
  const { rows } = await db.query<{ id: string }>(
    "insert into auth.users (name, email, email_verified) values ($1, lower($2), true) returning id",
    [name, email],
  );
  return { id: rows[0].id, created: true };
}

/** パスワードを直接設定する（デモ用アカウント専用。実ユーザーは招待リンクで本人が設定する） */
export async function setPassword(db: Client, userId: string, password: string): Promise<void> {
  const hash = await hashPassword(password);
  const updated = await db.query(
    "update auth.accounts set password = $2, updated_at = now() where user_id = $1 and provider_id = 'credential'",
    [userId, hash],
  );
  if (!updated.rowCount) {
    await db.query(
      "insert into auth.accounts (user_id, account_id, provider_id, password) values ($1::uuid, $3::text, 'credential', $2)",
      [userId, hash, userId],
    );
  }
}

export type Scope = { partnerId: string; tenantId: string | null };

export async function partnerIdBySlug(db: Client, slug: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>("select id from public.partners where slug = $1", [slug]);
  if (!rows[0]) throw new Error(`パートナー ${slug} が見つかりません`);
  return rows[0].id;
}

export async function tenantBySlug(db: Client, slug: string, partnerSlug = "demo"): Promise<{ id: string; partnerId: string; name: string }> {
  const { rows } = await db.query<{ id: string; partner_id: string; display_name: string }>(
    `select t.id, t.partner_id, t.display_name from public.tenants t
       join public.partners p on p.id = t.partner_id where t.slug = $1 and p.slug = $2`,
    [slug, partnerSlug],
  );
  if (!rows[0]) throw new Error(`会社 ${slug}（パートナー ${partnerSlug}）が見つかりません`);
  return { id: rows[0].id, partnerId: rows[0].partner_id, name: rows[0].display_name };
}

/**
 * 所属を登録する（あれば役割を更新して有効に戻す）。
 * 状態は active で作る。パスワードを設定するまではログインできないため、
 * 「招待中」はパスワード（auth.accounts の credential）の有無で判断する。
 */
export async function upsertMembership(
  db: Client,
  userId: string,
  scope: Scope,
  role: string,
  invitedBy: string | null = null,
): Promise<void> {
  await db.query(
    `insert into public.memberships (user_id, scope_type, partner_id, tenant_id, role, status, invited_by, invited_at)
     values ($1, $2, $3, $4, $5, 'active', $6, now())
     on conflict (user_id, partner_id, tenant_id)
     do update set role = excluded.role, status = 'active', updated_at = now()`,
    [userId, scope.tenantId ? "tenant" : "partner", scope.partnerId, scope.tenantId, role, invitedBy],
  );
}

/**
 * 初回パスワード設定用のトークンを作る。Better Auth のパスワード再設定と同じ形式
 * （auth.verifications の identifier = reset-password:<token>）なので、
 * /reset-password?token=... の画面でそのまま設定できる。
 */
export async function createSetupToken(db: Client, userId: string, hours: number): Promise<string> {
  const token = generateRandomString(24, "a-z", "A-Z", "0-9");
  await db.query(
    "insert into auth.verifications (identifier, value, expires_at) values ($1, $2, now() + make_interval(hours => $3))",
    [`reset-password:${token}`, userId, hours],
  );
  return token;
}
