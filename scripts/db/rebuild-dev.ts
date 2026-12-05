/**
 * 開発用 DB を作り直す（表をすべて消し、マイグレーションとシードを入れ直す）。手順：docs/dev-db-rebuild.md
 *
 *   npm run db:rebuild-dev                                    … 今の件数と、消えるものを見るだけ（何も変えない）
 *   npm run db:rebuild-dev -- --rehearse                      … 実際に作り直してから取り消す（リハーサル）
 *   npm run db:rebuild-dev -- --execute --confirm <接続先の名前> … 作り直す（元に戻せない）
 *
 * 消すもの：public の表すべて（受講の記録・証跡・監査ログなど消せない作りの表も、表ごと消す）、
 * auth（アカウント）・app（RLS 用の関数）・drizzle（マイグレーションの記録）のスキーマ、R2 の証跡 PDF と動画（V08）。
 * 残すもの：ロール app_user（パスワードもそのまま）、R2 のバケット、Vercel の環境変数。
 *
 * 消して作り直すまでを1つのトランザクションで行う。途中で失敗したら全体が取り消され、今の DB のまま残る。
 * 本番の DB を取り違えて消さないよう、次のどれかに当たるときは止める：
 *   - 本番のパートナー（is_demo = false）がある … 本番 DB にはデモ用パートナーだけの状態はありえない
 *   - VERCEL_ENV が production
 *   - DB に、手元にないマイグレーションの記録がある（手元のコードが古い）
 * ログに個人情報は出さない（件数だけ）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Client } from "pg";

import { deleteObject, r2Config } from "@/lib/storage/r2";

import { connectOwner, readArgs } from "../ops/_ops";
import { ownerUrl } from "./_env";

/** 件数を見る表（作り直しの前後で比べる） */
const COUNT_TABLES = [
  "public.partners",
  "public.tenants",
  "public.members",
  "public.courses",
  "public.deliveries",
  "public.learning_events",
  "public.evidence_reports",
  "public.audit_events",
  "public.mail_logs",
  "public.ai_generations",
  "public.ai_api_calls",
  "public.course_videos",
  "auth.users",
];

async function counts(db: Client): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of COUNT_TABLES) {
    // マイグレーションの前の DB にはまだない表もある（そのときは 0 件）
    const { rows: exists } = await db.query<{ ok: boolean }>(
      "select to_regclass($1) is not null as ok",
      [t],
    );
    if (!exists[0].ok) {
      out[t] = 0;
      continue;
    }
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int n from ${t}`,
    );
    out[t] = rows[0].n;
  }
  return out;
}

/** 接続先の名前（Neon のエンドポイント名。ホスト名の先頭）。--confirm に使う */
function targetName(): string {
  return new URL(ownerUrl()).hostname.split(".")[0].replace(/-pooler$/, "");
}

async function assertDevDb(db: Client) {
  if (process.env.VERCEL_ENV === "production")
    throw new Error("VERCEL_ENV が production です。本番では実行しません");
  const { rows: real } = await db.query<{ n: number }>(
    "select count(*)::int n from public.partners where not is_demo",
  );
  if (real[0].n > 0)
    throw new Error(
      `本番のパートナー（is_demo = false）が ${real[0].n} 件あります。本番の DB の可能性があるため止めます`,
    );
  const local = readMigrationFiles({
    migrationsFolder: join(process.cwd(), "db", "migrations"),
  });
  const newestLocal = Math.max(...local.map((m) => m.folderMillis));
  const { rows: applied } = await db.query<{ newest: string | null }>(
    "select max(created_at)::text newest from drizzle.__drizzle_migrations",
  );
  if (applied[0].newest && Number(applied[0].newest) > newestLocal)
    throw new Error(
      "DB に、手元にないマイグレーションが適用されています。手元のコードを最新にしてから実行してください",
    );
}

/** public の表・連番と、auth・app・drizzle のスキーマを消す（public スキーマ自体と権限は残す） */
async function dropAll(db: Client) {
  const { rows: tables } = await db.query<{ name: string }>(
    "select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname = 'public'",
  );
  for (const t of tables)
    await db.query(`drop table if exists ${t.name} cascade`);
  const { rows: seqs } = await db.query<{ name: string }>(
    "select format('%I.%I', sequence_schema, sequence_name) as name from information_schema.sequences where sequence_schema = 'public'",
  );
  for (const s of seqs) await db.query(`drop sequence if exists ${s.name}`);
  for (const schema of ["auth", "app", "drizzle"])
    await db.query(`drop schema if exists ${schema} cascade`);
  // 型・関数を public に置いていないこと（マイグレーションはすべて app・auth に置く）を確かめる
  const { rows: left } = await db.query<{ n: number }>(
    `select (select count(*) from pg_class where relnamespace = 'public'::regnamespace)
          + (select count(*) from pg_proc where pronamespace = 'public'::regnamespace)
          + (select count(*) from pg_type where typnamespace = 'public'::regnamespace and typtype in ('e', 'c', 'd'))::int as n`,
  );
  if (Number(left[0].n) > 0)
    throw new Error(
      "public に消し残しがあります（表・関数・型）。スクリプトを DB に合わせて直してください",
    );
}

/** db/migrations を順に適用し、drizzle の記録（npm run db:migrate と同じ形）も書く */
async function applyMigrations(db: Client): Promise<number> {
  const migrations = readMigrationFiles({
    migrationsFolder: join(process.cwd(), "db", "migrations"),
  });
  await db.query("create schema drizzle");
  await db.query(
    "create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)",
  );
  for (const m of migrations) {
    for (const stmt of m.sql) if (stmt.trim()) await db.query(stmt);
    await db.query(
      "insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)",
      [m.hash, m.folderMillis],
    );
  }
  return migrations.length;
}

/** 作り直した後の状態を確かめる（失敗したら取り消す） */
async function verifyFresh(db: Client, expectedMigrations: number) {
  const problems: string[] = [];
  const c = await counts(db);
  if (c["public.partners"] !== 1)
    problems.push(`パートナーが ${c["public.partners"]} 件（1件のはず）`);
  if (c["auth.users"] !== 0)
    problems.push(`アカウントが ${c["auth.users"]} 件（0件のはず）`);
  const { rows: mig } = await db.query<{ n: number }>(
    "select count(*)::int n from drizzle.__drizzle_migrations",
  );
  if (mig[0].n !== expectedMigrations)
    problems.push(`マイグレーションの記録が ${mig[0].n} 件`);
  const { rows: off } = await db.query<{ n: number }>(
    "select count(*)::int n from pg_trigger where not tgisinternal and tgenabled = 'D'",
  );
  if (off[0].n > 0) problems.push(`無効のトリガーが ${off[0].n} 件`);
  const { rows: rls } = await db.query<{ n: number }>(
    "select count(*)::int n from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not (relrowsecurity and relforcerowsecurity)",
  );
  if (rls[0].n > 0) problems.push(`RLS が強制されていない表が ${rls[0].n} 件`);
  const { rows: grant } = await db.query<{ ok: boolean }>(
    "select has_table_privilege('app_user', 'public.members', 'select') and has_table_privilege('app_user', 'auth.users', 'select') as ok",
  );
  if (!grant[0].ok) problems.push("app_user に表の権限がない");
  if (problems.length)
    throw new Error(`作り直した後の確認で問題：${problems.join("、")}`);
  return c;
}

async function main() {
  const args = readArgs();
  const execute = args.execute === true;
  const rehearse = args.rehearse === true;
  if (execute && rehearse)
    throw new Error("--execute と --rehearse は一緒に使えません");
  const name = targetName();
  if (execute && args.confirm !== name)
    throw new Error(
      `作り直すには --confirm ${name} を付けてください（接続先の取り違え防止）`,
    );

  const db = await connectOwner();
  try {
    await assertDevDb(db);
    const before = await counts(db);
    const { rows: files } = await db.query<{ key: string }>(
      // R2 の保存場所は lib/dal/evidence.ts の evidenceObjectKey と同じ形（evidence/<会社>/<証跡>.pdf）
      "select 'evidence/' || tenant_id || '/' || id || '.pdf' as key from public.evidence_reports",
    );
    // 動画（V08）：作り直すと教材の版の ID が変わり、置いた動画は使えなくなるので消す（入れ直しは npm run video:upload）
    const { rows: hasVideos } = await db.query<{ ok: boolean }>("select to_regclass('public.course_videos') is not null as ok");
    if (hasVideos[0].ok) {
      const { rows } = await db.query<{ key: string }>(
        "select k as key from public.course_videos cross join lateral (values (storage_path), (poster_path)) as x(k) where k is not null",
      );
      files.push(...rows);
    }
    console.log(`接続先の名前：${name}`);
    console.log("今の件数：", JSON.stringify(before));
    console.log(`R2 の証跡 PDF と動画（あれば）：${files.length} 件`);
    if (!execute && !rehearse) {
      console.log(
        `確認だけです（何も変えていません）。リハーサルは --rehearse、作り直しは --execute --confirm ${name}`,
      );
      return;
    }

    const started = Date.now();
    await db.query("begin");
    let after: Record<string, number>;
    try {
      await db.query("set local lock_timeout = '10s'");
      await dropAll(db);
      const n = await applyMigrations(db);
      await db.query(
        readFileSync(join(process.cwd(), "db", "seed.sql"), "utf8"),
      );
      after = await verifyFresh(db, n);
      console.log(
        `マイグレーション ${n} 件とシードを入れ直しました（${((Date.now() - started) / 1000).toFixed(1)} 秒）`,
      );
      console.log("作り直した後の件数：", JSON.stringify(after));
      if (rehearse) {
        await db.query("rollback");
        const back = await counts(db);
        const same = JSON.stringify(back) === JSON.stringify(before);
        console.log(
          same
            ? "リハーサル：作り直せることを確かめ、取り消しました（DB は元のまま）"
            : `リハーサルの取り消し後の件数が元と違います：${JSON.stringify(back)}`,
        );
        if (!same) process.exitCode = 1;
        return;
      }
      await db.query("commit");
    } catch (e) {
      await db.query("rollback").catch(() => undefined);
      throw e;
    }
    console.log("作り直しました。");

    // R2 の証跡 PDF（DB を確定した後。消せなかったものは一覧を出す。ファイル名に個人情報は入っていない）
    if (files.length) {
      if (!r2Config()) {
        console.log(
          "R2 の設定がないため、次のファイルは R2 の管理画面で消してください：",
        );
        for (const f of files) console.log(`  ${f.key}`);
      } else {
        const failed: string[] = [];
        for (const f of files)
          await deleteObject(f.key).catch(() => failed.push(f.key));
        console.log(`R2 の証跡 PDF と動画：${files.length - failed.length} 件を削除`);
        if (failed.length) {
          console.log("消せなかったファイル（R2 の管理画面で消す）：");
          for (const k of failed) console.log(`  ${k}`);
        }
      }
    }
    console.log(
      "続き：docs/dev-db-rebuild.md の「作り直した後」（デモ用アカウント・確認用の会社・標準教材・確認）",
    );
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
