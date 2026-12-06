/**
 * 管理者を招待する：ユーザーと所属を登録し、初回パスワード設定のリンクをメールで送る。
 *
 *   npm run ops:invite -- --tenant smart-flow --email you@example.com --name "山田 太郎" [--role tenant_owner]
 *   npm run ops:invite -- --partner demo --email you@example.com --name "山田 太郎" [--role partner_owner]
 *
 * --no-send  メールを送らない（リンクは表示しない。登録とトークン作成だけ）
 * リンクの有効期限は72時間。送り直すときは同じコマンドをもう一度実行する。
 * リンク先は APP_BASE_URL（なければ BETTER_AUTH_URL → localhost）。Preview の利用者を招待するときは
 *   APP_BASE_URL=https://<Preview の URL> npm run ops:invite -- ...
 * のように送り先の環境の URL を指定する。
 */
import { maskAddress, sendMail } from "@/lib/email/send";
import { invitationMail } from "@/lib/email/templates";

import {
  appBaseUrl,
  connectOwner,
  createSetupToken,
  ensureUser,
  partnerIdBySlug,
  readArgs,
  tenantBySlug,
  upsertMembership,
} from "./_ops";
import { OPERATOR_LABEL } from "@/lib/brand";

const EXPIRES_HOURS = 72;
const TENANT_ROLES = ["tenant_owner", "tenant_admin", "tenant_viewer"];
const PARTNER_ROLES = ["partner_owner", "partner_consultant"];

async function main() {
  const args = readArgs();
  const email = String(args.email ?? "").trim();
  const name = String(args.name ?? "").trim();
  if (!/^[^@\s]+@[^@\s]+$/.test(email) || !name || (!args.tenant && !args.partner)) {
    throw new Error('使い方：npm run ops:invite -- --tenant <slug> --email <アドレス> --name "<氏名>" [--role tenant_owner]');
  }
  const db = await connectOwner();
  try {
    await db.query("begin");
    let scope: { partnerId: string; tenantId: string | null };
    let orgName: string;
    let role: string;
    if (args.tenant) {
      const t = await tenantBySlug(db, String(args.tenant), args.partner ? String(args.partner) : undefined);
      scope = { partnerId: t.partnerId, tenantId: t.id };
      orgName = t.name;
      role = String(args.role ?? "tenant_owner");
      if (!TENANT_ROLES.includes(role)) throw new Error(`--role は ${TENANT_ROLES.join(" / ")}`);
    } else {
      const slug = String(args.partner);
      scope = { partnerId: await partnerIdBySlug(db, slug), tenantId: null };
      const { rows } = await db.query<{ display_name: string }>("select display_name from public.partners where slug = $1", [slug]);
      orgName = rows[0].display_name;
      role = String(args.role ?? "partner_owner");
      if (!PARTNER_ROLES.includes(role)) throw new Error(`--role は ${PARTNER_ROLES.join(" / ")}`);
    }
    const user = await ensureUser(db, email, name);
    await upsertMembership(db, user.id, scope, role);
    const token = await createSetupToken(db, user.id, EXPIRES_HOURS);
    await db.query("commit");
    console.log(`登録しました：${maskAddress(email)} → ${orgName}（${role}）${user.created ? "" : "※既存のユーザー"}`);

    if (args["no-send"]) {
      console.log("メールは送っていません（--no-send）");
      return;
    }
    const base = appBaseUrl();
    if (base.startsWith("http://localhost")) console.log("注意：リンク先が localhost です（Preview・本番の利用者には APP_BASE_URL を指定）");
    const url = `${base}/reset-password?token=${token}`;
    const { id } = await sendMail(
      invitationMail(email, { tenantName: orgName, inviterLabel: OPERATOR_LABEL, url, expiresHours: EXPIRES_HOURS }),
    );
    console.log(id ? `招待メールを送りました（Resend のID：${id}）` : "RESEND_API_KEY がないため送信していません");
  } catch (e) {
    await db.query("rollback").catch(() => {});
    throw e;
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
