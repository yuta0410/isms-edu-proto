/**
 * GET /api/video-watch/csv?delivery=<配信ID>
 * 配信の受講者ごとの動画の視聴の記録を CSV で返す（会社の管理者だけ。OEM は受講者個人を見られないので断る）
 */
import { getDalContext } from "@/lib/dal/context";
import { getVideoWatchByDelivery } from "@/lib/dal/video-watch";
import { videoWatchCsv } from "@/lib/video-watch";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const ctx = await getDalContext();
  if (!ctx) return Response.json({ error: "ログインが必要です" }, { status: 401 });
  if (ctx.isOem) return Response.json({ error: "この操作はできません（受講者ごとの記録は会社の管理者だけが見られます）" }, { status: 403 });
  const id = new URL(request.url).searchParams.get("delivery") ?? "";
  if (!UUID.test(id)) return Response.json({ error: "配信が見つかりません" }, { status: 404 });
  const data = await getVideoWatchByDelivery(ctx, id);
  if (!data) return Response.json({ error: "配信が見つかりません" }, { status: 404 });
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  return new Response(videoWatchCsv(data.title, data.rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="video-watch_${today}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
