/**
 * 毎日のバックアップ（T24）：DB を書き出して R2 の backups/ に置き、30日を過ぎたものを消す。docs/backup.md
 * 定期実行（Vercel Schedules → /api/cron/backup）と、運営の手動実行（npm run db:backup -- --upload）から呼ぶ。
 */
import "server-only";

import { Client } from "pg";

import { withExplicitSslMode } from "@/lib/db/ssl";
import {
  deleteObject,
  listObjects,
  putObject,
  type R2Object,
} from "@/lib/storage/r2";

import { dumpDatabase } from "./format";

export const BACKUP_PREFIX = "backups/";
export const KEEP_DAYS = 30;
/** 古いものを消しても、最低これだけは残す（新しいバックアップが続けて失敗していても全部は消えない） */
const KEEP_AT_LEAST = 7;

export function backupKey(now: Date): string {
  return `${BACKUP_PREFIX}${now.toISOString().replace(/[:.]/g, "-")}.json.gz`;
}

/** 消してよい古いバックアップ：30日より前のもの。ただし新しい順に7件は必ず残す */
export function expiredBackups(objects: R2Object[], now: Date): R2Object[] {
  const all = objects
    .filter(
      (o) => o.key.startsWith(BACKUP_PREFIX) && o.key.endsWith(".json.gz"),
    )
    .sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());
  const limit = now.getTime() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  return all
    .slice(KEEP_AT_LEAST)
    .filter((o) => o.lastModified.getTime() < limit);
}

export interface BackupResult {
  key: string;
  bytes: number;
  tables: number;
  rows: number;
  deleted: number;
}

/** ownerUrl：DB の所有者ロールの直接接続（RLS を通らずに全社のデータを読む） */
export async function runBackup(
  ownerUrl: string,
  now = new Date(),
): Promise<BackupResult> {
  const db = new Client({ connectionString: withExplicitSslMode(ownerUrl) });
  await db.connect();
  let dump: Awaited<ReturnType<typeof dumpDatabase>>;
  try {
    dump = await dumpDatabase(db, now);
  } finally {
    await db.end();
  }
  const key = backupKey(now);
  await putObject(key, dump.gz, {
    contentType: "application/gzip",
    overwrite: false,
    metadata: {
      sha256: dump.sha256,
      migrations: String(dump.meta.migrations.count),
    },
  });

  // 保存できたときだけ、古いものを消す
  const old = expiredBackups(await listObjects(BACKUP_PREFIX), now);
  for (const o of old) await deleteObject(o.key);

  return {
    key,
    bytes: dump.gz.length,
    tables: dump.meta.tables.length,
    rows: dump.meta.tables.reduce((a, t) => a + t.rows, 0),
    deleted: old.length,
  };
}
