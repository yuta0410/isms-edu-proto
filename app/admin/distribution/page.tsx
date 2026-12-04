import { DistributionView } from "@/components/admin/distribution-view";
import { requireDalContext } from "@/lib/dal/context";
import { countSkippedToday } from "@/lib/dal/delivery-writes";
import { listDistributions } from "@/lib/dal/distributions";
import { getPassRate } from "@/lib/dal/tenant-settings";

export default async function DistributionPage() {
  const ctx = await requireDalContext();
  const [rows, skippedToday, passRate] = await Promise.all([listDistributions(ctx), countSkippedToday(ctx), getPassRate(ctx)]);
  return <DistributionView rows={rows} skippedToday={skippedToday} passRate={passRate} />;
}
