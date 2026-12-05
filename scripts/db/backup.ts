/**
 * DB のバックアップを手で作る（T24。docs/backup.md）。本番では毎日 /api/cron/backup が自動で行う。
 *
 *   npm run db:backup -- --out <ファイル>   … 書き出して手元のファイルに保存する（R2 には送らない）
 *   npm run db:backup -- --upload           … 書き出して R2 の backups/ に保存し、30日を過ぎたものを消す
 *
 * 接続先は DATABASE_URL_UNPOOLED（既定は .env.development.local の開発用 DB）。手元のファイルには
 * 個人情報が入るので、使い終わったら消す。本番のバックアップを手元に保存しない（復元は R2 から読む）。
 */
import { writeFileSync } from "node:fs";

import { dumpDatabase } from "@/lib/backup/format";
import { runBackup } from "@/lib/backup/run";

import { connectOwner, readArgs } from "../ops/_ops";
import { ownerUrl } from "./_env";

async function main() {
  const args = readArgs();
  if (typeof args.out === "string") {
    const db = await connectOwner();
    try {
      const { meta, gz, sha256 } = await dumpDatabase(db);
      writeFileSync(args.out, gz);
      const rows = meta.tables.reduce((a, t) => a + t.rows, 0);
      console.log(
        `保存しました：${meta.tables.length} 表・${rows} 行・${gz.length} バイト（sha256 ${sha256.slice(0, 12)}…）`,
      );
    } finally {
      await db.end();
    }
    return;
  }
  if (args.upload === true) {
    const r = await runBackup(ownerUrl());
    console.log(
      `R2 に保存しました：${r.key}（${r.tables} 表・${r.rows} 行・${r.bytes} バイト）。古いもの ${r.deleted} 件を削除`,
    );
    return;
  }
  throw new Error("使い方：npm run db:backup -- --out <ファイル> | --upload");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
