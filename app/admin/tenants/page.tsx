import { TenantsScreen } from "@/components/admin/tenants-view";
import { requireDalContext } from "@/lib/dal/context";
import { listTenantAccounts } from "@/lib/dal/tenants";

export default async function TenantsPage() {
  const ctx = await requireDalContext();
  return <TenantsScreen accounts={await listTenantAccounts(ctx)} />;
}
