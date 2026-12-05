/**
 * バックアップを空の DB に復元する（T24。docs/backup.md「復元のしかた」）。
 *
 * 読むもの（どちらか）：
 *   --file <ファイル>   手元のバックアップ
 *   --key <R2 のキー>   R2 の backups/…（R2 の接続情報は .env.local など、今の環境変数の値を使う）
 * 復元先（どれか）：
 *   --pglite                                   組み込みの Postgres に、マイグレーションを入れてから復元する（練習・確認用。何も残らない）
 *   --target <env ファイル> --rehearse          その DB に復元してから取り消す（リハーサル）
 *   --target <env ファイル> --apply --confirm <接続先の名前>
 *                                              その DB に復元する。復元先は、マイグレーションだけを適用した空の DB にする
 *
 * 復元先の env ファイルには DATABASE_URL_UNPOOLED（所有者ロールの直接接続）を書く。データが入っている DB には復元しない。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { Client } from "pg";

import {
  parseBackup,
  restoreDatabase,
  type Queryable,
} from "@/lib/backup/format";
import { withExplicitSslMode } from "@/lib/db/ssl";
import { getObject } from "@/lib/storage/r2";

import { readArgs } from "../ops/_ops";

async function load(args: Record<string, string | true>): Promise<Uint8Array> {
  if (typeof args.file === "string") return readFileSync(args.file);
  if (typeof args.key === "string") {
    const body = await getObject(args.key);
    if (!body) throw new Error(`R2 に ${args.key} がありません`);
    return body;
  }
  throw new Error("--file か --key を指定してください");
}

async function main() {
  const args = readArgs();
  const gz = await load(args);
  const { meta } = parseBackup(gz);
  const rows = meta.tables.reduce((a, t) => a + t.rows, 0);
  console.log(
    `バックアップ：${meta.createdAt} 作成、マイグレーション ${meta.migrations.count} 件、${meta.tables.length} 表・${rows} 行`,
  );

  if (args.pglite === true) {
    const db = new PGlite();
    await migrate(drizzle(db), {
      migrationsFolder: join(process.cwd(), "db", "migrations"),
    });
    const { restored } = await restoreDatabase(db as unknown as Queryable, gz, {
      rehearse: false,
      log: console.log,
    });
    console.log(
      `組み込みの Postgres に復元：${Object.values(restored).reduce((a, b) => a + b, 0)} 行（件数はバックアップと一致）`,
    );
    await db.close();
    return;
  }

  if (typeof args.target !== "string")
    throw new Error(
      "復元先（--pglite か --target <env ファイル>）を指定してください",
    );
  const url = (
    parseEnv(readFileSync(args.target, "utf8")) as Record<string, string>
  ).DATABASE_URL_UNPOOLED;
  if (!url)
    throw new Error(`${args.target} に DATABASE_URL_UNPOOLED がありません`);
  const u = new URL(url);
  const name = u.hostname.split(".")[0].replace(/-pooler$/, "");
  console.log(
    `復元先：${u.username}@${u.host}${u.pathname}（接続先の名前 ${name}）`,
  );
  const rehearse = args.rehearse === true;
  if (!rehearse && !(args.apply === true && args.confirm === name))
    throw new Error(
      `リハーサルは --rehearse、復元は --apply --confirm ${name}`,
    );
  const db = new Client({ connectionString: withExplicitSslMode(url) });
  await db.connect();
  try {
    await restoreDatabase(db, gz, { rehearse, log: console.log });
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
