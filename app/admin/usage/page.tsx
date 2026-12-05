import { OemOnly } from "@/components/oem-only";
import { OPS_KEY, UsageScreen } from "@/components/admin/usage-view";
import { PRICING_SOURCE, priceFor, usdJpy } from "@/lib/ai/pricing";
import { getUsageBreakdown, getUsageByTenant, listUsedModels } from "@/lib/dal/ai-usage";
import { requireDalContext } from "@/lib/dal/context";
import { getRenderUsageByTenant } from "@/lib/dal/render-jobs";
import { renderCostUsdPerHour } from "@/lib/render/contract";
import { resolvePeriod } from "@/lib/usage-report";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

// OEM 専用の画面（API 使用量）。会社の管理者が URL を直接開いたときは、データを読まずに権限なしの案内だけを出す。
// 見えるのは自分のパートナーの企業と運営の分だけ（DB の RLS で守る）
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const ctx = await requireDalContext();
  if (!ctx.isOem) return <OemOnly>{null}</OemOnly>;
  const sp = await searchParams;
  const period = resolvePeriod({ period: one(sp.period), from: one(sp.from), to: one(sp.to) });
  const tenant = one(sp.tenant);
  const selected = tenant === OPS_KEY || (tenant && /^[0-9a-f-]{36}$/i.test(tenant)) ? tenant : null;
  const [rows, models, renders] = await Promise.all([
    getUsageByTenant(ctx, period.from, period.to),
    listUsedModels(ctx, period.from, period.to),
    getRenderUsageByTenant(ctx, period.from, period.to),
  ]);
  // 一覧にない企業（他のパートナーの企業など）の内訳は読まない
  const visible = selected !== null && rows.some((r) => (r.tenantId ?? OPS_KEY) === selected);
  const breakdown = visible
    ? await getUsageBreakdown(ctx, selected === OPS_KEY ? null : selected, period.from, period.to)
    : null;
  return (
    <UsageScreen
      period={period}
      rate={usdJpy()}
      rows={rows}
      selected={selected}
      breakdown={breakdown}
      unpricedModels={models.filter((m) => !priceFor(m))}
      source={PRICING_SOURCE}
      renders={renders}
      renderUsdPerHour={renderCostUsdPerHour()}
    />
  );
}
