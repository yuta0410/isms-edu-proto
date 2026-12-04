import { DistributionView } from "@/components/admin/distribution-view";
import { requireDalContext } from "@/lib/dal/context";
import { countSkippedToday } from "@/lib/dal/delivery-writes";
import { listDistributions } from "@/lib/dal/distributions";

export default async function DistributionPage() {
  const ctx = await requireDalContext();
  const [rows, skippedToday] = await Promise.all([listDistributions(ctx), countSkippedToday(ctx)]);
  return <DistributionView rows={rows} skippedToday={skippedToday} />;
}
