import { ScheduleScreen } from "@/components/admin/schedule-view";
import { requireDalContext } from "@/lib/dal/context";
import { listTenantAccounts } from "@/lib/dal/tenants";

export default async function SchedulePage() {
  const ctx = await requireDalContext();
  return <ScheduleScreen accounts={await listTenantAccounts(ctx)} />;
}
