import { ScheduleScreen } from "@/components/admin/schedule-view";
import { OemOnly } from "@/components/oem-only";
import { requireDalContext } from "@/lib/dal/context";
import { listTenantAccounts } from "@/lib/dal/tenants";

// OEM 専用の画面。会社の管理者が URL を直接開いたときは、データを読まずに権限なしの案内だけを出す
export default async function Page() {
  const ctx = await requireDalContext();
  if (!ctx.isOem) return <OemOnly>{null}</OemOnly>;
  return <ScheduleScreen accounts={await listTenantAccounts(ctx)} />;
}
