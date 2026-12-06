import Link from "next/link";

import { CampaignEditor, EMPTY_CAMPAIGN } from "@/components/admin/phishing/campaign-editor";
import { PhishingHeader, PhishingNotice } from "@/components/admin/phishing/notice";
import { TenantOnly } from "@/components/tenant-only";
import { aiConfig } from "@/lib/ai/config";
import { estimatePhishingCost } from "@/lib/ai/phishing";
import { requireDalContext } from "@/lib/dal/context";
import { getMyPlanUsage, planDenied } from "@/lib/dal/plans";

// AI での文面の生成（サーバーアクション）に時間がかかるため
export const maxDuration = 120;

export default async function NewPhishingPage() {
  const ctx = await requireDalContext();
  if (ctx.isOem) return <TenantOnly message="標的型メール訓練は各社の管理者が行います。">{null}</TenantOnly>;
  const denied = planDenied(await getMyPlanUsage(ctx), "phishing_training", "標的型メール訓練");
  const canEdit = ["tenant_owner", "tenant_admin"].includes(ctx.admin.role ?? "");
  return (
    <div className="min-h-screen">
      <PhishingHeader title="新しい訓練を作る" description="件名・本文を AI で作るか、手で書きます。保存した後に、送る相手を選んで送信します">
        <Link href="/admin/phishing" className="text-sm text-muted-foreground hover:underline">← 訓練の一覧</Link>
      </PhishingHeader>
      <div className="mx-auto flex max-w-4xl flex-col gap-4 px-4 py-6 sm:px-6">
        <PhishingNotice />
        {denied ? (
          <p role="alert" className="rounded-md border px-4 py-3 text-sm">{denied}</p>
        ) : (
          <CampaignEditor initial={EMPTY_CAMPAIGN} estimate={estimatePhishingCost(aiConfig().model)} canEdit={canEdit} />
        )}
      </div>
    </div>
  );
}
