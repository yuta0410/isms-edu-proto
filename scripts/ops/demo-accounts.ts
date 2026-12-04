/**
 * デモ用アカウント（lib/demo/accounts.ts）を作る／パスワードを合わせ直す。何度実行してもよい。
 * パスワードは環境変数 DEMO_ACCOUNT_PASSWORD（12文字以上）。画面にもログにも出さない。
 *
 *   npm run ops:demo-accounts
 */
import { DEMO_ACCOUNTS } from "@/lib/demo/accounts";

import { connectOwner, ensureUser, partnerIdBySlug, setPassword, tenantBySlug, upsertMembership } from "./_ops";

async function main() {
  const password = process.env.DEMO_ACCOUNT_PASSWORD;
  if (!password || password.length < 12) throw new Error("DEMO_ACCOUNT_PASSWORD（12文字以上）を設定してください");
  const db = await connectOwner();
  try {
    await db.query("begin");
    for (const a of DEMO_ACCOUNTS) {
      const user = await ensureUser(db, a.email, a.name);
      await setPassword(db, user.id, password);
      const scope =
        a.scope.type === "partner"
          ? { partnerId: await partnerIdBySlug(db, a.scope.partnerSlug), tenantId: null }
          : await tenantBySlug(db, a.scope.tenantSlug, "demo").then((t) => ({ partnerId: t.partnerId, tenantId: t.id }));
      await upsertMembership(db, user.id, scope, a.role);
      console.log(`  ${user.created ? "作成" : "更新"}：${a.email}（${a.role}）`);
    }
    await db.query("commit");
    console.log("デモ用アカウントの準備ができました");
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
