import { MaterialsView } from "@/components/admin/materials-view";
import { requireDalContext } from "@/lib/dal/context";
import { listPolicies } from "@/lib/dal/policies";

export default async function MaterialsPage() {
  const ctx = await requireDalContext();
  const { policies, shared } = await listPolicies(ctx);
  return <MaterialsView initialPolicies={policies} initialShared={shared} />;
}
