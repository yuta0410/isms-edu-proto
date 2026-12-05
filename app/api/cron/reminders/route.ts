/**
 * 自動リマインド（受講期限の3日前〜当日、未受講者に1回）。
 * 定期実行（Vercel Schedules、本番の設定は T24）か、`npm run ops:remind` から呼ぶ。
 * CRON_SECRET（16文字以上）を Authorization: Bearer で送った呼び出しだけを受け付ける。
 * CRON_SECRET が未設定なら、だれも呼べない（503）。
 */
import { cronAuthorized as authorized } from "@/lib/cron/auth";
import { runAutoReminders } from "@/lib/dal/delivery-writes";

async function handle(request: Request): Promise<Response> {
  const ok = authorized(request);
  if (ok === null) return Response.json({ error: "CRON_SECRET が設定されていません" }, { status: 503 });
  if (!ok) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const result = await runAutoReminders();
    console.info(`[cron] 自動リマインド：送信 ${result.sent} 通・失敗 ${result.failed} 通`);
    return Response.json(result);
  } catch (e) {
    console.error("[cron] 自動リマインドに失敗", e instanceof Error ? e.name : "unknown");
    return Response.json({ error: "failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
