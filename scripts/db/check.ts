/**
 * マイグレーションとシードを、組み込みの Postgres（PGlite）で検証する。
 * Neon に接続しなくても動く。
 *
 *   npm run db:check
 *
 * 1. db/migrations を Drizzle の migrator で適用 → db/seed.sql を投入
 * 2. lib/db/schema.ts（Drizzle）と DB の列が一致しているか
 * 3. RLS・app_user ロール・set_config による文脈の受け渡し
 * 4. DB が拒否すべき操作（テナントをまたぐ参照など）
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import * as schema from "@/lib/db/schema";

const root = process.cwd();

let failures = 0;
const ok = (label: string) => console.log(`  ✔ ${label}`);
function ng(label: string, detail?: unknown) {
  failures++;
  console.log(`  ✘ ${label}${detail ? `\n      ${String(detail)}` : ""}`);
}

async function expectReject(db: PGlite, label: string, sql: string, asRole?: string) {
  try {
    await db.exec(`begin; ${asRole ? `set local role ${asRole};` : ""} ${sql}; rollback;`);
    ng(`${label}（拒否されるべき操作が通った）`);
  } catch (e) {
    await db.exec("rollback").catch(() => {});
    ok(`${label} → 拒否: ${(e as Error).message.split("\n")[0]}`);
  }
}

async function main() {
  const client = new PGlite();

  console.log("■ マイグレーション（Drizzle migrator）");
  try {
    await migrate(drizzle(client), { migrationsFolder: join(root, "db", "migrations") });
    ok("db/migrations");
  } catch (e) {
    ng("db/migrations", (e as Error & { cause?: Error }).cause?.message ?? (e as Error).message);
    process.exit(1);
  }

  console.log("■ シード投入");
  try {
    await client.exec(readFileSync(join(root, "db", "seed.sql"), "utf8"));
    ok("db/seed.sql");
  } catch (e) {
    ng("db/seed.sql", (e as Error).message);
    process.exit(1);
  }

  console.log("■ 件数");
  const tables = (
    await client.query<{ name: string }>(
      `select schemaname || '.' || tablename as name from pg_tables
        where schemaname in ('public', 'auth') order by schemaname desc, tablename`,
    )
  ).rows.map((r) => r.name);
  for (const t of tables) {
    const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from ${t}`);
    console.log(`  ${t.padEnd(24)} ${rows[0].n}`);
  }

  console.log("■ 配信ごとの完了 / 対象（デモ画面の数字）");
  const dist = await client.query<{ tenant: string; title: string; done: number; total: number }>(`
    select t.slug as tenant, d.title, count(*) filter (where e.status = 'completed')::int as done, count(*)::int as total
      from deliveries d join tenants t on t.id = d.tenant_id join enrollments e on e.delivery_id = d.id
     group by t.slug, d.title, d.distributed_at order by t.slug, d.distributed_at`);
  for (const r of dist.rows) console.log(`  ${r.tenant.padEnd(10)} ${r.title.padEnd(20)} ${r.done}/${r.total}`);

  console.log("■ Drizzle スキーマ（lib/db/schema.ts）と DB の一致");
  const drizzleTables = (Object.values(schema) as unknown[]).filter((v): v is PgTable => v instanceof PgTable);
  const covered = new Set<string>();
  for (const table of drizzleTables) {
    const cfg = getTableConfig(table);
    const name = `${cfg.schema ?? "public"}.${cfg.name}`;
    covered.add(name);
    const { rows } = await client.query<{ column_name: string; is_nullable: string }>(
      `select column_name, is_nullable from information_schema.columns
        where table_schema = $1 and table_name = $2`,
      [cfg.schema ?? "public", cfg.name],
    );
    const db = new Map(rows.map((r) => [r.column_name, r.is_nullable === "NO"]));
    const problems: string[] = [];
    for (const col of cfg.columns) {
      if (!db.has(col.name)) problems.push(`${col.name} が DB にない`);
      else if (db.get(col.name) !== col.notNull) problems.push(`${col.name} の NOT NULL が不一致`);
      db.delete(col.name);
    }
    for (const extra of db.keys()) problems.push(`${extra} が Drizzle にない`);
    if (problems.length) ng(name, problems.join(" / "));
  }
  const missing = tables.filter((t) => !covered.has(t));
  if (missing.length) ng(`Drizzle に定義のない表: ${missing.join(", ")}`);
  if (!failures) ok(`${drizzleTables.length} 表すべて一致`);

  console.log("■ RLS");
  const noRls = await client.query<{ relname: string }>(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`,
  );
  if (noRls.rows.length === 0) ok("public の全表で RLS が有効");
  else ng(`RLS 無効: ${noRls.rows.map((r) => r.relname).join(", ")}`);

  const role = await client.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
    "select rolbypassrls, rolsuper from pg_roles where rolname = 'app_user'",
  );
  if (role.rows[0] && !role.rows[0].rolbypassrls && !role.rows[0].rolsuper)
    ok("app_user は BYPASSRLS / SUPERUSER を持たない");
  else ng("app_user の属性が不正", JSON.stringify(role.rows[0]));

  const tenantA = (await client.query<{ id: string }>("select id from tenants where slug = 'smart-flow'")).rows[0].id;
  await client.exec("begin; set local role app_user;");
  await client.query("select set_config('app.tenant_id', $1, true), set_config('app.user_id', '', true)", [tenantA]);
  const ctx = await client.query<{ tenant: string | null; user_id: string | null }>(
    "select app.current_tenant_id() as tenant, app.current_user_id() as user_id",
  );
  let leaked = 0;
  // 受講者のログインリンク・ログイン状態（T06）は関数経由だけで使い、app_user には権限がない
  const FUNCTION_ONLY = ["public.learner_link_tokens", "public.learner_sessions"];
  for (const t of tables.filter((x) => x.startsWith("public.") && !FUNCTION_ONLY.includes(x))) {
    const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from ${t}`);
    leaked += rows[0].n;
  }
  await client.exec("rollback");
  if (ctx.rows[0].tenant === tenantA && ctx.rows[0].user_id === null)
    ok("set_config で渡した値を app.current_*() で読める（空文字は NULL）");
  else ng("app.current_*() の値が不正", JSON.stringify(ctx.rows[0]));
  if (leaked === 0) ok("所属の確認できない文脈（user_id なし）では、app_user から public の全表が 0 行");
  else ng(`app_user から ${leaked} 行読めた`);
  const ctxAfter = await client.query<{ tenant: string | null }>("select app.current_tenant_id() as tenant");
  if (ctxAfter.rows[0].tenant === null) ok("文脈はトランザクション終了で消える");
  else ng("トランザクション終了後も文脈が残っている");

  console.log("■ DB が拒否すべき操作");
  const one = async (sql: string) => (await client.query<{ id: string }>(sql)).rows[0].id;
  const tenantB = await one("select id from tenants where slug = 'chiyoda'");
  const partner = await one("select id from partners where slug = 'demo'");
  const memberB = await one(`select id from members where tenant_id = '${tenantB}' limit 1`);
  const deliveryA = await one(`select id from deliveries where tenant_id = '${tenantA}' limit 1`);
  const draftVersion = await one("select id from course_versions where status = 'draft' limit 1");

  await expectReject(client, "A社の配信に B社の受講者を登録する",
    `insert into enrollments (partner_id, tenant_id, delivery_id, member_id)
     values ('${partner}', '${tenantA}', '${deliveryA}', '${memberB}')`);
  await expectReject(client, "別パートナーとテナントの組み合わせで受講者を作る",
    `insert into partners (id, slug, display_name, brand_name) values ('00000000-0000-0000-0000-0000000000aa', 'other', 'o', 'o');
     insert into members (partner_id, tenant_id, name) values ('00000000-0000-0000-0000-0000000000aa', '${tenantA}', 'x')`);
  await expectReject(client, "未承認（下書き）の版を配信する",
    `insert into deliveries (partner_id, tenant_id, course_version_id, title, due_on)
     values ('${partner}', '${tenantA}', '${draftVersion}', 'x', '2027-01-01')`);
  await expectReject(client, "他社専用の教材（千代田の版を承認したもの）を A社に配信する",
    `update course_versions set status = 'approved', approved_at = now() where id = '${draftVersion}';
     insert into deliveries (partner_id, tenant_id, course_version_id, title, due_on)
     values ('${partner}', '${tenantA}', '${draftVersion}', 'x', '2027-01-01')`);
  await expectReject(client, "監査ログを書き換える（所有者でもトリガーで拒否）",
    "insert into audit_events (action) values ('test'); update audit_events set action = 'x'");
  await expectReject(client, "学習ログを削除する（所有者でもトリガーで拒否）", "delete from learning_events");
  await expectReject(client, "app_user が学習ログを更新する（権限なし）",
    "update learning_events set duration_sec = 0", "app_user");
  await expectReject(client, "app_user が証跡を削除する（権限なし）", "delete from evidence_reports", "app_user");
  await expectReject(client, "app_user がログインリンクの表を直接読む（関数経由だけ）", "select * from learner_link_tokens", "app_user");
  await expectReject(client, "app_user がログイン状態の表に直接書く（関数経由だけ）",
    "insert into learner_sessions (partner_id, tenant_id, member_id, token_hash, expires_at) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), repeat('a', 64), now())", "app_user");
  await expectReject(client, "完了なのに完了日時がない受講記録",
    "update enrollments set status = 'completed', completed_at = null where status = 'not_started'");
  await expectReject(client, "テナントスコープの教材に tenant_id がない",
    `insert into courses (scope, partner_id, slug, title) values ('tenant', '${partner}', 'x', 'x')`);

  console.log("■ 自動で埋まる列");
  const scope = await client.query<{ ok: boolean }>(
    `select bool_and(s.tenant_id is not distinct from c.tenant_id) as ok
       from slides s join course_versions v on v.id = s.course_version_id join courses c on c.id = v.course_id`,
  );
  if (scope.rows[0].ok) ok("slides.tenant_id が教材の tenant_id と一致");
  else ng("slides.tenant_id が教材と不一致");

  await client.close();
  console.log(failures === 0 ? "\nすべて成功" : `\n失敗 ${failures} 件`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
