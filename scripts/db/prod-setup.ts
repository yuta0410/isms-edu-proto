/**
 * 本番 DB の初期設定と確認（T24）。手順：docs/operations.md「本番 DB の初期設定」
 *
 *   npm run db:prod:setup                              … 接続先と今の状態を見るだけ（何も変えない）
 *   npm run db:prod:setup -- --check                     … 下の確認だけ（DB を変えない）
 *   npm run db:prod:setup -- --apply --confirm <接続先の名前>
 *                                                      … マイグレーションの適用・app_user の設定・確認
 *
 * 接続情報は .env.production.local（Git に入らない）だけから読む。開発用の .env.* の値は使わない
 * （本番の値が足りないときに開発用の値で動いてしまうのを防ぐ。開発用 DB は構造の比較のためだけに読む）。必要な項目：
 *   DATABASE_URL_UNPOOLED … 本番 Neon の所有者ロールの直接接続（マイグレーション用）
 *   DATABASE_URL          … 本番 Neon のプール接続（アプリが使う。ホスト名だけ使い、ユーザーは app_user に差し替える）
 *   APP_DB_PASSWORD       … app_user のパスワード（Vercel の Production と同じ値）
 *
 * 確認（どれも本番 DB にデータを残さない）：
 *   1. RLS・トリガー・関数・app_user の権限が、開発用 DB（同じマイグレーションを適用済み）と同じ
 *   2. すべての表で RLS が有効かつ強制、無効のトリガーがない
 *   3. app_user で接続でき、SUPERUSER・BYPASSRLS がない
 *   4. app_user が文脈なしで書き込もうとすると断られる（取り消し前提のトランザクションで試す）
 *   5. デモ用パートナー・シードが入っていない
 * 接続文字列・パスワードは画面に出さない（接続先はユーザー名・ホスト名・DB 名だけ）。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";

import { withExplicitSslMode } from "../../lib/db/ssl";

const PROD_FILE = ".env.production.local";

function readEnvFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  return parseEnv(readFileSync(file, "utf8")) as Record<string, string>;
}

function describe(url: string): string {
  const u = new URL(url);
  return `${u.username}@${u.host}${u.pathname}`;
}

function endpointName(url: string): string {
  return new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");
}

function appUrl(pooled: string, password: string): string {
  const u = new URL(pooled);
  u.username = "app_user";
  u.password = password;
  return withExplicitSslMode(u.toString());
}

/** RLS・トリガー・関数・権限の「指紋」（中身の比較用。行のデータは読まない） */
async function fingerprint(c: Client): Promise<Record<string, string[]>> {
  const q = async (sql: string) =>
    (await c.query<{ k: string }>(sql)).rows.map((r) => r.k);
  return {
    "RLS のポリシー": await q(
      `select format('%s.%s %s %s %s | %s | %s', schemaname, tablename, policyname, cmd, roles::text,
              coalesce(qual, ''), coalesce(with_check, '')) as k
         from pg_policies where schemaname in ('public', 'auth') order by 1`,
    ),
    トリガー: await q(
      `select format('%s %s', tgrelid::regclass::text, tgname) as k
         from pg_trigger where not tgisinternal order by 1`,
    ),
    関数: await q(
      `select format('%s.%s(%s) definer=%s', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), p.prosecdef) as k
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'app', 'auth') order by 1`,
    ),
    "app_user の表の権限": await q(
      `select format('%s.%s %s', table_schema, table_name, privilege_type) as k
         from information_schema.role_table_grants where grantee = 'app_user' order by 1`,
    ),
    "表と RLS の設定": await q(
      `select format('%s.%s rls=%s force=%s', n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity) as k
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'auth') and c.relkind = 'r' order by 1`,
    ),
  };
}

function diff(a: string[], b: string[]): { onlyA: string[]; onlyB: string[] } {
  const sa = new Set(a);
  const sb = new Set(b);
  return {
    onlyA: a.filter((x) => !sb.has(x)),
    onlyB: b.filter((x) => !sa.has(x)),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const check = args.includes("--check");
  const confirm = args[args.indexOf("--confirm") + 1];
  // --file：.env.production.local の代わりのファイル（スクリプトの動作確認用。--apply では使えない）
  const file = args.includes("--file")
    ? args[args.indexOf("--file") + 1]
    : PROD_FILE;
  if (apply && file !== PROD_FILE)
    throw new Error("--apply は .env.production.local でだけ使えます");
  if (!existsSync(file)) throw new Error(`${file} がありません`);

  const prod = readEnvFile(file);
  const owner = prod.DATABASE_URL_UNPOOLED
    ? withExplicitSslMode(prod.DATABASE_URL_UNPOOLED)
    : prod.DATABASE_URL_UNPOOLED;
  const pooled = prod.DATABASE_URL;
  const password = prod.APP_DB_PASSWORD;
  const missing = [
    ["DATABASE_URL_UNPOOLED", owner],
    ["DATABASE_URL", pooled],
    ["APP_DB_PASSWORD", password],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length)
    throw new Error(`${file} に ${missing.join("・")} がありません`);
  if (password.length < 24)
    throw new Error("APP_DB_PASSWORD は24文字以上にしてください");

  const devRaw = readEnvFile(".env.development.local").DATABASE_URL_UNPOOLED;
  const dev = devRaw ? withExplicitSslMode(devRaw) : devRaw;
  const sameAsDev = !!dev && new URL(dev).hostname === new URL(owner).hostname;
  if (apply && sameAsDev)
    throw new Error(
      "本番の接続先が開発用 DB と同じです。.env.production.local を確かめてください",
    );

  const name = endpointName(owner);
  console.log(`接続先：${describe(owner)}（接続先の名前 ${name}）`);

  const db = new Client({ connectionString: owner });
  await db.connect();
  try {
    const { rows: ver } = await db.query<{ v: string }>(
      "select current_setting('server_version') as v",
    );
    // 空の DB には drizzle の表がない（同じ SQL の中で参照すると、使わない分岐でもエラーになる）
    const { rows: has } = await db.query<{ exists: boolean }>(
      "select to_regclass('drizzle.__drizzle_migrations') is not null as exists",
    );
    const applied = has[0].exists
      ? (
          await db.query<{ n: number }>(
            "select count(*)::int as n from drizzle.__drizzle_migrations",
          )
        ).rows[0].n
      : 0;
    console.log(
      `PostgreSQL ${ver[0].v}、適用済みのマイグレーション：${applied} 件`,
    );
    if (!apply && !check) {
      console.log(
        `見るだけです（何も変えていません）。確認は --check、適用は --apply --confirm ${name}`,
      );
      return;
    }
    if (apply && confirm !== name)
      throw new Error(
        `適用するには --confirm ${name} を付けてください（接続先の取り違え防止）`,
      );
    if (apply) await applySetup(db, owner, password);

    const problems = await runChecks(db, {
      pooled,
      password,
      dev: sameAsDev ? undefined : dev,
    });
    if (problems.length) {
      console.log("\n確認：問題あり");
      for (const p of problems) console.log(`  - ${p}`);
      process.exitCode = 1;
    } else console.log("\n確認：問題なし");
  } finally {
    await db.end();
  }
}

/** マイグレーション（npm run db:migrate と同じ。適用済みは飛ばす）と app_user の設定 */
async function applySetup(db: Client, owner: string, password: string) {
  const pool = new Pool({ connectionString: owner, max: 1 });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: join(process.cwd(), "db", "migrations"),
    });
  } finally {
    await pool.end();
  }
  const { rows: mig } = await db.query<{ n: number }>(
    "select count(*)::int n from drizzle.__drizzle_migrations",
  );
  console.log(`マイグレーション：${mig[0].n} 件を適用済み`);
  // Neon の所有者ロールは SUPERUSER・BYPASSRLS の属性を変えられない（付いていないことは確認の 3 で確かめる）
  await db.query(
    `alter role app_user with login password ${db.escapeLiteral(password)}`,
  );
  console.log("app_user：ログインとパスワードを設定");
}

/** 確認（DB にデータを残さない）。問題の一覧を返す */
async function runChecks(
  db: Client,
  o: { pooled: string; password: string; dev?: string },
): Promise<string[]> {
  const problems: string[] = [];

  // 1. 開発用 DB との比較（RLS のポリシー・トリガー・関数・権限・RLS の設定）
  if (!o.dev) {
    problems.push(
      "開発用 DB と比べられませんでした（接続情報がないか、接続先が開発用 DB と同じ）",
    );
  } else {
    const devDb = new Client({ connectionString: o.dev });
    await devDb.connect();
    try {
      const [a, b] = [await fingerprint(db), await fingerprint(devDb)];
      for (const k of Object.keys(a)) {
        const d = diff(a[k], b[k]);
        if (d.onlyA.length || d.onlyB.length) {
          problems.push(
            `${k} が開発用 DB と違う（本番だけ ${d.onlyA.length} 件、開発用だけ ${d.onlyB.length} 件）`,
          );
          for (const x of d.onlyA.slice(0, 5)) console.log(`  本番だけ：${x}`);
          for (const x of d.onlyB.slice(0, 5))
            console.log(`  開発用だけ：${x}`);
        } else console.log(`${k}：開発用 DB と同じ（${a[k].length} 件）`);
      }
    } finally {
      await devDb.end();
    }
  }

  // 2. RLS の強制・無効のトリガー・デモ用データ
  const one = async (sql: string) =>
    (await db.query<{ n: number }>(sql)).rows[0].n;
  const loose = await one(
    `select count(*)::int n from pg_class
      where relnamespace = 'public'::regnamespace and relkind = 'r' and not (relrowsecurity and relforcerowsecurity)`,
  );
  if (loose) problems.push(`RLS が強制されていない表が ${loose} 件`);
  const off = await one(
    "select count(*)::int n from pg_trigger where not tgisinternal and tgenabled = 'D'",
  );
  if (off) problems.push(`無効のトリガーが ${off} 件`);
  const demo = await one(
    "select count(*)::int n from public.partners where is_demo or slug = 'demo'",
  );
  if (demo) problems.push("デモ用パートナーが入っています（本番に入れない）");
  const rows = await one(
    `select ((select count(*) from public.partners) + (select count(*) from public.tenants)
           + (select count(*) from auth.users))::int as n`,
  );
  console.log(`データ：パートナー・会社・アカウントの合計 ${rows} 件`);

  // 3. アプリと同じ接続（プール接続のホスト × app_user）
  const app = new Client({ connectionString: appUrl(o.pooled, o.password) });
  await app.connect();
  try {
    const { rows: r } = await app.query<{
      u: string;
      su: boolean;
      bypass: boolean;
    }>(
      "select current_user as u, rolsuper as su, rolbypassrls as bypass from pg_roles where rolname = current_user",
    );
    console.log(
      `アプリの接続：${r[0].u}（SUPERUSER=${r[0].su}、BYPASSRLS=${r[0].bypass}）`,
    );
    if (r[0].u !== "app_user" || r[0].su || r[0].bypass)
      problems.push("アプリの接続のロールが app_user でないか、権限が強すぎる");
    // 4. 文脈なしの書き込みは RLS で断られるはず（取り消し前提。成功しても取り消すので何も残らない）
    await app.query("begin");
    try {
      await app.query(
        "insert into public.partners (slug, display_name, brand_name) values ('rls-check', 'RLS check', 'RLS check')",
      );
      problems.push("app_user が文脈なしでパートナーを追加できてしまう");
    } catch (e) {
      // 42501 = 権限・RLS による拒否。ほかの理由で失敗したなら確認になっていない
      const code = (e as { code?: string }).code;
      if (code === "42501")
        console.log("app_user の文脈なしの書き込み：RLS で断られた（正しい）");
      else problems.push(`書き込みの確認が別の理由で失敗（コード ${code}）`);
    } finally {
      await app.query("rollback");
    }
  } finally {
    await app.end();
  }
  return problems;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
