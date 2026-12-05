import { TenantsScreen } from "@/components/admin/tenants-view";
import { OemOnly } from "@/components/oem-only";
import { requireDalContext } from "@/lib/dal/context";
import { listTenantPlans } from "@/lib/dal/plans";
import { listTenantAccounts } from "@/lib/dal/tenants";
import { getVideoWatchByTenant } from "@/lib/dal/video-watch";

// OEM 専用の画面。会社の管理者が URL を直接開いたときは、データを読まずに権限なしの案内だけを出す
export default async function Page() {
  const ctx = await requireDalContext();
  if (!ctx.isOem) return <OemOnly>{null}</OemOnly>;
  const [accounts, plans, videoStats] = await Promise.all([listTenantAccounts(ctx), listTenantPlans(ctx), getVideoWatchByTenant(ctx)]);
  return <TenantsScreen accounts={accounts} plans={plans} videoStats={videoStats} />;
}
