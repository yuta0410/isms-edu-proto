import { TenantsScreen } from "@/components/admin/tenants-view";
import { OemOnly } from "@/components/oem-only";
import { requireDalContext } from "@/lib/dal/context";
import { listTenantPlans } from "@/lib/dal/plans";
import { isPartnerOwner, listTakenSlugs, listTenantAdmins } from "@/lib/dal/tenant-admin";
import { listTenantAccounts } from "@/lib/dal/tenants";
import { getVideoWatchByTenant } from "@/lib/dal/video-watch";

// OEM 専用の画面。会社の管理者が URL を直接開いたときは、データを読まずに権限なしの案内だけを出す
export default async function Page() {
  const ctx = await requireDalContext();
  if (!ctx.isOem) return <OemOnly>{null}</OemOnly>;
  const canManage = isPartnerOwner(ctx);
  const [accounts, plans, videoStats, admins, takenSlugs] = await Promise.all([
    listTenantAccounts(ctx),
    listTenantPlans(ctx),
    getVideoWatchByTenant(ctx),
    listTenantAdmins(ctx),
    listTakenSlugs(ctx),
  ]);
  return (
    <TenantsScreen
      accounts={accounts}
      plans={plans}
      videoStats={videoStats}
      manage={{ canManage, admins: admins.map((a) => ({ tenantId: a.tenantId, name: a.name, email: a.email, role: a.role, hasPassword: a.hasPassword, invitedAt: a.invitedAt })), takenSlugs }}
    />
  );
}
