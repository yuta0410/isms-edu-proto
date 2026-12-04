import { OemDashboard } from "@/components/dashboard/oem-dashboard";
import { TenantDashboard } from "@/components/dashboard/tenant-dashboard";
import { requireDalContext } from "@/lib/dal/context";
import { listDeliverySummaries, listTenantEnrollments } from "@/lib/dal/enrollments";

// 1つの URL で役割ごとに中身を変える：会社の管理者は自社のホーム、OEM は横断の統括画面。
// データは DAL（lib/dal）から RLS つきで読む。
export default async function DashboardPage() {
  const ctx = await requireDalContext();
  const summaries = await listDeliverySummaries(ctx);
  if (ctx.isOem) return <OemDashboard summaries={summaries} />;
  const rows = await listTenantEnrollments(ctx);
  return <TenantDashboard rows={rows} summaries={summaries} />;
}
