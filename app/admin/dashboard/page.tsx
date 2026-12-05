import { OemDashboard } from "@/components/dashboard/oem-dashboard";
import { TenantDashboard } from "@/components/dashboard/tenant-dashboard";
import { getGenerationUsage } from "@/lib/dal/ai-generations";
import { requireDalContext } from "@/lib/dal/context";
import {
  listDeliverySummaries,
  listTenantEnrollments,
} from "@/lib/dal/enrollments";
import { getOemCategoryStats, getTenantInsights } from "@/lib/dal/insights";

// 1つの URL で役割ごとに中身を変える：会社の管理者は自社のホーム、OEM は横断の統括画面。
// データは DAL（lib/dal）から RLS つきで読む。数値はすべて DB から計算する（T16）。
export default async function DashboardPage() {
  const ctx = await requireDalContext();
  if (ctx.isOem) {
    const [summaries, categoryStats] = await Promise.all([
      listDeliverySummaries(ctx),
      getOemCategoryStats(ctx),
    ]);
    return <OemDashboard summaries={summaries} categoryStats={categoryStats} />;
  }
  const [summaries, rows, insights, usage] = await Promise.all([
    listDeliverySummaries(ctx),
    listTenantEnrollments(ctx),
    getTenantInsights(ctx),
    getGenerationUsage(ctx),
  ]);
  // 会社の管理者には、今月の教材の生成回数と上限までの残りだけを出す（料金は出さない）
  return (
    <TenantDashboard
      rows={rows}
      summaries={summaries}
      insights={insights}
      aiUsage={{ used: usage.used, limit: usage.limit, planName: usage.planName }}
    />
  );
}
