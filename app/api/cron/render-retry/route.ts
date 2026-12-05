/**
 * 動画の書き出しの順番待ち（サーバーが 429 を返した依頼）を依頼し直す（2分ごと。Vercel Schedules）。
 * CRON_SECRET（16文字以上）を Authorization: Bearer で送った呼び出しだけを受け付ける。未設定なら 503。
 * 管理画面の動画の画面を開いているあいだは、画面の読み直しからも依頼し直す（定期実行が動いていない Preview でも進む）。
 */
import { cronAuthorized as authorized } from "@/lib/cron/auth";
import { retryDueRenderJobs } from "@/lib/dal/render-jobs";

async function handle(request: Request): Promise<Response> {
  const ok = authorized(request);
  if (ok === null) return Response.json({ error: "CRON_SECRET が設定されていません" }, { status: 503 });
  if (!ok) return Response.json({ error: "unauthorized" }, { status: 401 });
  const result = await retryDueRenderJobs(10);
  if (result.retried > 0) {
    console.info(`[cron] 書き出しの依頼し直し：${result.retried} 件（受付 ${result.accepted}・順番待ち ${result.deferred}・失敗 ${result.failed}）`);
  }
  return Response.json(result);
}

export const GET = handle;
export const POST = handle;
