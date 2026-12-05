/**
 * 毎日のバックアップ（T24。docs/backup.md）。Vercel Schedules から1日1回呼ぶ。
 * CRON_SECRET を Authorization: Bearer で送った呼び出しだけを受け付ける。
 * DB の所有者ロール（DATABASE_URL_UNPOOLED）で全社のデータを読み、R2 の backups/ に保存する。
 * ログには件数と大きさだけを出す（中身・個人情報は出さない）。
 */
import { runBackup } from "@/lib/backup/run";
import { cronAuthorized } from "@/lib/cron/auth";
import { r2Config } from "@/lib/storage/r2";

export const maxDuration = 300;

async function handle(request: Request): Promise<Response> {
  const ok = cronAuthorized(request);
  if (ok === null)
    return Response.json(
      { error: "CRON_SECRET が設定されていません" },
      { status: 503 },
    );
  if (!ok) return Response.json({ error: "unauthorized" }, { status: 401 });
  const ownerUrl = process.env.DATABASE_URL_UNPOOLED;
  if (!ownerUrl || !r2Config())
    return Response.json(
      { error: "DB か R2 の設定がありません" },
      { status: 503 },
    );
  try {
    const r = await runBackup(ownerUrl);
    console.info(
      `[cron] バックアップ：${r.tables} 表・${r.rows} 行・${r.bytes} バイトを保存、古いもの ${r.deleted} 件を削除`,
    );
    return Response.json(r);
  } catch (e) {
    console.error(
      "[cron] バックアップに失敗",
      e instanceof Error ? e.name : "unknown",
    );
    return Response.json({ error: "failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
