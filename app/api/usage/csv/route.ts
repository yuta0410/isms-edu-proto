/**
 * GET /api/usage/csv?period=this|last|custom&from=YYYY-MM-DD&to=YYYY-MM-DD
 * API 使用量の企業ごとの一覧を CSV で返す（OEM だけ。中身は RLS で自分のパートナーの分だけ）
 */
import { usdJpy } from "@/lib/ai/pricing";
import { getUsageByTenant } from "@/lib/dal/ai-usage";
import { getDalContext } from "@/lib/dal/context";
import { resolvePeriod, usageCsv } from "@/lib/usage-report";

export async function GET(request: Request) {
  const ctx = await getDalContext();
  if (!ctx) return Response.json({ error: "ログインが必要です" }, { status: 401 });
  if (!ctx.isOem) return Response.json({ error: "この操作はできません" }, { status: 403 });
  const q = new URL(request.url).searchParams;
  const period = resolvePeriod({ period: q.get("period") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined });
  const rows = await getUsageByTenant(ctx, period.from, period.to);
  const body = usageCsv(period, usdJpy(), rows);
  const name = `api-usage_${period.fromDate}_${period.toDate}.csv`;
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
