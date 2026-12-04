/**
 * 接続先の Neon DB を確かめる（読み取りのみ）。
 *
 *   npm run db:verify
 *
 * 1. 所有者ロール（DATABASE_URL_UNPOOLED）：表ごとの件数・配信ごとの完了 / 対象
 * 2. RLS の設定漏れ（有効化・FORCE・ポリシーのない表）
 * 3. アプリ（DATABASE_URL のホスト × app_user）：ロールの属性と、所属の確認できない文脈
 *    （user_id なし）では行が見えないこと。所属ごとの見え方は npm run db:test:rls で確かめる
 */
import { Client } from "pg";

import { appDatabaseUrl } from "@/lib/db/url";

import { describe, ownerUrl } from "./_env";

const TABLES = [
  "partners", "tenants", "memberships", "members", "groups", "group_members", "courses",
  "course_versions", "slides", "quizzes", "policies", "policy_rules", "deliveries",
  "delivery_targets", "enrollments", "learning_events", "evidence_reports", "audit_events",
];

async function counts(c: Client) {
  const out: Record<string, number> = {};
  for (const t of TABLES) out[t] = (await c.query<{ n: number }>(`select count(*)::int n from public.${t}`)).rows[0].n;
  return out;
}

async function main() {
  const owner = new Client({ connectionString: ownerUrl() });
  await owner.connect();
  console.log(`■ 所有者ロール ${describe(ownerUrl())}`);
  const all = await counts(owner);
  for (const [t, n] of Object.entries(all)) console.log(`  ${t.padEnd(18)} ${n}`);
  const dist = await owner.query<{ tenant: string; title: string; done: number; total: number }>(`
    select t.slug tenant, d.title, count(*) filter (where e.status = 'completed')::int done, count(*)::int total
      from deliveries d join tenants t on t.id = d.tenant_id join enrollments e on e.delivery_id = d.id
     group by 1, 2, d.distributed_at order by 1, d.distributed_at`);
  console.log("■ 配信ごとの完了 / 対象");
  for (const r of dist.rows) console.log(`  ${r.tenant.padEnd(10)} ${r.title.padEnd(20)} ${r.done}/${r.total}`);
  const loose = await owner.query<{ relname: string }>(`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and (not c.relrowsecurity or not c.relforcerowsecurity
            or (not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
                -- ポリシーがなくても、アプリ（app_user）に権限を与えていない表は関数経由でしか触れないので漏れではない
                and has_table_privilege('app_user', c.oid, 'select, insert, update, delete')))`);
  console.log("■ RLS の設定漏れ（有効化・FORCE・ポリシー）");
  console.log(loose.rows.length ? `  あり：${loose.rows.map((r) => r.relname).join(", ")}` : "  なし");
  const tenants = (await owner.query<{ id: string; slug: string; partner_id: string }>(
    "select id, slug, partner_id from tenants order by slug")).rows;
  await owner.end();

  const url = appDatabaseUrl();
  const app = new Client({ connectionString: url });
  await app.connect();
  console.log(`■ アプリ接続 ${describe(url)}`);
  const role = (await app.query(
    "select current_user, rolsuper, rolbypassrls from pg_roles where rolname = current_user")).rows[0];
  console.log(`  ロール ${role.current_user} / SUPERUSER=${role.rolsuper} / BYPASSRLS=${role.rolbypassrls}`);
  const ok = role.current_user === "app_user" && !role.rolsuper && !role.rolbypassrls && loose.rows.length === 0;

  for (const t of [{ slug: "(文脈なし)", id: "", partner_id: "" }, ...tenants]) {
    await app.query("begin");
    await app.query(
      "select set_config('app.tenant_id', $1, true), set_config('app.partner_id', $2, true)",
      [t.id, t.partner_id]);
    const seen = await counts(app);
    await app.query("rollback");
    const total = Object.values(seen).reduce((a, b) => a + b, 0);
    console.log(`  ${t.slug.padEnd(12)} 見える行 合計 ${total}（受講者 ${seen.members} / 受講記録 ${seen.enrollments}）`);
  }
  await app.end();
  console.log(ok ? "\n接続の確認：成功" : "\n接続の確認：失敗");
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
