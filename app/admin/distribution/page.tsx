import { DistributionView } from "@/components/admin/distribution-view";
import { requireDalContext } from "@/lib/dal/context";
import { listDistributions } from "@/lib/dal/distributions";

export default async function DistributionPage() {
  const ctx = await requireDalContext();
  return <DistributionView rows={await listDistributions(ctx)} />;
}
