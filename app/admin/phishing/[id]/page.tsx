import Link from "next/link";
import { notFound } from "next/navigation";

import { CampaignEditor } from "@/components/admin/phishing/campaign-editor";
import { PhishingHeader, PhishingNotice } from "@/components/admin/phishing/notice";
import { CampaignResults } from "@/components/admin/phishing/results";
import { SendPanel } from "@/components/admin/phishing/send-panel";
import { TenantOnly } from "@/components/tenant-only";
import { aiConfig } from "@/lib/ai/config";
import { estimatePhishingCost } from "@/lib/ai/phishing";
import { requireDalContext, formatJst } from "@/lib/dal/context";
import { getMailQuota } from "@/lib/dal/delivery-writes";
import { listMembers } from "@/lib/dal/members";
import { getCampaign } from "@/lib/dal/phishing";
import { difficultyLabel, senderKindLabel, trainingSenderName } from "@/lib/phishing/content";

// AI での文面の生成と、送信（サーバーアクション）に時間がかかるため
export const maxDuration = 120;

export default async function PhishingCampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireDalContext();
  if (ctx.isOem) return <TenantOnly message="訓練の結果は各社の管理者だけが見られます。">{null}</TenantOnly>;
  const { id } = await params;
  const data = await getCampaign(ctx, id);
  if (!data) notFound();
  const { campaign: c, targets } = data;
  const canEdit = ["tenant_owner", "tenant_admin"].includes(ctx.admin.role ?? "");

  if (c.status === "draft") {
    const [{ members, groups }, quota] = await Promise.all([listMembers(ctx), getMailQuota(ctx)]);
    return (
      <div className="min-h-screen">
        <PhishingHeader title={c.title} description="下書き：内容を確かめてから、送る相手を選んで送信します">
          <Link href="/admin/phishing" className="text-sm text-muted-foreground hover:underline">← 訓練の一覧</Link>
        </PhishingHeader>
        <div className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-6 sm:px-6">
          <PhishingNotice />
          <CampaignEditor
            id={c.id}
            initial={{
              title: c.title, theme: c.theme, difficulty: c.difficulty, senderKind: c.senderKind, senderName: c.senderName,
              subject: c.subject, body: c.body, hints: c.hints, reportGuide: c.reportGuide, source: c.source,
            }}
            estimate={estimatePhishingCost(aiConfig().model)}
            canEdit={canEdit}
          />
          <SendPanel
            id={c.id}
            members={members.map((m) => ({ id: m.id, name: m.name, department: m.department, hasEmail: !!m.email, active: m.status !== "inactive", groups: m.groups }))}
            groups={groups.map((g) => ({ id: g.id, name: g.name, memberCount: g.member_count }))}
            mail={{ senderName: c.senderName, subject: c.subject, body: c.body, reportGuide: c.reportGuide }}
            remaining={quota.remaining}
            canEdit={canEdit}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <PhishingHeader title={c.title} description={`送信済み（${formatJst(c.sentAt)}）・${c.theme}・${difficultyLabel(c.difficulty)}`}>
        <Link href="/admin/phishing" className="text-sm text-muted-foreground hover:underline">← 訓練の一覧</Link>
      </PhishingHeader>
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6">
        <PhishingNotice />
        <details className="rounded-md border bg-card p-4 text-sm">
          <summary className="cursor-pointer font-medium">送った文面</summary>
          <div className="mt-3 flex flex-col gap-1 text-xs">
            <p>差出人：{trainingSenderName(c.senderName)}（{senderKindLabel(c.senderKind)}）</p>
            <p>件名：{c.subject}</p>
            <pre className="mt-2 font-sans whitespace-pre-wrap">{c.body}</pre>
            {c.hints.length > 0 && (
              <>
                <p className="mt-2 font-medium">見分けるポイント</p>
                <ul className="list-disc pl-5">
                  {c.hints.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </details>
        <CampaignResults
          campaignId={c.id}
          canEdit={canEdit}
          rows={targets.map((t) => ({
            id: t.id, name: t.name, department: t.department, sendStatus: t.sendStatus, sendError: t.sendError,
            clickedAt: formatJst(t.clickedAt), clickCount: t.clickCount, reportLinkAt: formatJst(t.reportLinkAt), reportedAt: formatJst(t.reportedAt),
          }))}
        />
      </div>
    </div>
  );
}
