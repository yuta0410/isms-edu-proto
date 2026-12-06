/**
 * 証跡（受講記録の証明・実施報告）。会社の管理者が自社の分だけを発行する（T15）。
 * OEM は受講者個人の記録を見ないため使えない（審査で必要な場合は後日「監査対応モード」で対応）。
 */
import { EvidenceView } from "@/components/admin/evidence-view";
import { TenantOnly } from "@/components/tenant-only";
import { requireDalContext } from "@/lib/dal/context";
import { listCourseApprovals } from "@/lib/dal/courses";
import { getEvidenceOptions, listEvidence } from "@/lib/dal/evidence";

/** 既定の期間：今日から1年前まで（日本時間） */
function defaultPeriod() {
  const fmt = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(d);
  const now = new Date();
  const from = new Date(now);
  from.setFullYear(from.getFullYear() - 1);
  return { from: fmt(from), to: fmt(now) };
}

export default async function EvidencePage() {
  const ctx = await requireDalContext();
  const message = "証跡には受講者の氏名が含まれるため、各社の管理者が出力します。";
  if (ctx.isOem) return <TenantOnly message={message}>{null}</TenantOnly>;
  const [options, reports, approvals] = await Promise.all([getEvidenceOptions(ctx), listEvidence(ctx), listCourseApprovals(ctx)]);
  return (
    <TenantOnly message={message}>
      <EvidenceView options={options} reports={reports} defaults={defaultPeriod()} approvals={approvals} />
    </TenantOnly>
  );
}
