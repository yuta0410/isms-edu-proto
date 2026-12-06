"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Sparkles,
  Lightbulb,
  Mail,
  Copy,
  Check,
  X,
  SquareKanban,
} from "lucide-react";

import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { DeliverySummary } from "@/lib/dal/enrollments";
import { QUIZ_CATEGORY_LABEL } from "@/lib/deck-rules";
import {
  MIN_ANSWERS,
  WEAK_RATE,
  type OemCategoryStat,
} from "@/lib/insight-types";
import { visibleTenants } from "@/lib/scope";
import { useWorkspace } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import {
  CourseSummaryCards,
  DashboardSection,
  DeliverySummaryTable,
  WeaknessMeters,
  summarizeDeliveries,
} from "@/components/dashboard/shared";
import { EmptyState } from "@/components/empty-state";

/**
 * OEM（監査事業者）向け統括ダッシュボード。全テナントの健康状態を俯瞰し、
 * 選択した企業の弱点分析から追加コンサル提案（アップセル）へつなげる。
 */
export function OemDashboard({
  summaries,
  categoryStats,
}: {
  summaries: DeliverySummary[];
  categoryStats: OemCategoryStat[];
}) {
  const ws = useWorkspace();
  const tenants = visibleTenants(ws);
  // 契約企業が0社のとき（本番の開始直後など）は先頭がないので空文字にし、下で「まだありません」を出す
  const [corp, setCorp] = useState<string>(tenants[0]?.id ?? "");
  const [showUpsell, setShowUpsell] = useState(false);
  const [copied, setCopied] = useState(false);

  // 企業を切り替えたら、表示中の提案メールパネルを閉じる
  // （adjust-state-during-render パターンで effect の連鎖再レンダーを回避）。
  const [prevCorp, setPrevCorp] = useState(corp);
  if (corp !== prevCorp) {
    setPrevCorp(corp);
    setShowUpsell(false);
    setCopied(false);
  }

  const statsOf = (id: string) => categoryStats.filter((c) => c.corp === id);
  // 弱点＝回答が十分にあり、不正解率が一番高い分野（集計は5人以上の分野だけ）
  const weakestOf = (id: string) =>
    statsOf(id)
      .filter((c) => c.answered >= MIN_ANSWERS)
      .sort((a, b) => b.incorrectRate - a.incorrectRate)[0];
  const companyName = tenants.find((t) => t.id === corp)?.name ?? "対象企業";
  const weakest = weakestOf(corp);
  const upsellEmail = weakest
    ? `${companyName} ご担当者様

いつも大変お世話になっております。${ws.partner.name}です。

情報セキュリティ教育の確認テストを集計したところ、「${QUIZ_CATEGORY_LABEL[weakest.category]}」の分野で不正解率が ${weakest.incorrectRate}% と、ほかの分野より高い結果となりました（初回の回答 ${weakest.answered} 問）。

つきましては、この分野に絞った追加の教育やフォローアップをご提案いたします。内容や進め方は、ご状況をうかがったうえでご相談させてください。

ご多忙のところ恐れ入りますが、ご検討のほどよろしくお願い申し上げます。

${ws.partner.name}`
    : "";
  const tenantRows = summaries.filter((r) => r.corp === corp);

  async function copyUpsellEmail() {
    try {
      await navigator.clipboard.writeText(upsellEmail);
    } catch {
      /* clipboard may be unavailable in some contexts; ignore in prototype */
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  if (tenants.length === 0) {
    return (
      <div className="min-h-screen">
        <header className="flex h-16 items-center border-b bg-card px-6">
          <div>
            <h1 className="font-heading text-base font-semibold">
              統括ダッシュボード
            </h1>
            <p className="text-xs text-muted-foreground">
              {ws.partner.name} / 契約企業 0 社
            </p>
          </div>
        </header>
        <div className="mx-auto max-w-6xl px-6 py-6">
          <DashboardSection
            title="契約企業ポートフォリオ"
            description="会社を登録すると、各社の受講状況・弱点分析がここに表示されます。"
          >
            <EmptyState className="border-y py-4">
              まだ契約企業がありません。会社の登録と管理者の招待は運営が行います（運用マニュアル「モニター企業を開設する」）。
            </EmptyState>
          </DashboardSection>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-6">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="font-heading text-base font-semibold">
              統括ダッシュボード
            </h1>
            <p className="text-xs text-muted-foreground">
              {ws.partner.name} / 全 {tenants.length} 社の契約企業
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/admin/generate" className="hidden sm:block">
            <Button variant="outline" size="sm" className="gap-2">
              <Sparkles className="size-3.5" />
              新しい教材を生成
            </Button>
          </Link>
          <label className="sr-only" htmlFor="oem-corp">
            対象企業
          </label>
          <select
            id="oem-corp"
            value={corp}
            onChange={(e) => setCorp(e.target.value)}
            className="hidden h-8 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:block dark:bg-input/30"
          >
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        {/* ポートフォリオ：全テナントのヘルス */}
        <DashboardSection
          title="契約企業ポートフォリオ"
          description="行をクリックすると、その企業の弱点分析・受講状況に切り替わります。"
        >
          <div className="overflow-x-auto border-y">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>企業名</TableHead>
                  <TableHead>業種</TableHead>
                  <TableHead>受講完了率</TableHead>
                  <TableHead>平均点</TableHead>
                  <TableHead>最弱点カテゴリ</TableHead>
                  <TableHead className="text-right">シグナル</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tenants.map((t) => {
                  const s = summarizeDeliveries(
                    summaries.filter((r) => r.corp === t.id),
                  );
                  const w = weakestOf(t.id);
                  const worst = w?.incorrectRate ?? null;
                  const selected = t.id === corp;
                  return (
                    <TableRow
                      key={t.id}
                      onClick={() => setCorp(t.id)}
                      aria-selected={selected}
                      className={cn(
                        "cursor-pointer",
                        selected && "bg-primary/5",
                      )}
                    >
                      <TableCell className="font-medium">
                        <button
                          type="button"
                          onClick={() => setCorp(t.id)}
                          className="text-left hover:underline"
                        >
                          {t.name}
                        </button>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {t.industry}
                      </TableCell>
                      <TableCell>{s.completionRate}%</TableCell>
                      <TableCell>
                        {s.avgScore !== null ? `${s.avgScore} 点` : "—"}
                      </TableCell>
                      <TableCell>
                        {w ? (
                          `${QUIZ_CATEGORY_LABEL[w.category]}（${worst}%）`
                        ) : (
                          <span className="text-muted-foreground">
                            集計できる回答なし
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {worst === null ? (
                          <Badge variant="muted">—</Badge>
                        ) : worst >= 50 ? (
                          <Badge variant="info">
                            <Lightbulb className="size-3" />
                            提案機会あり
                          </Badge>
                        ) : worst >= WEAK_RATE ? (
                          <Badge variant="warning">要フォロー</Badge>
                        ) : (
                          <Badge variant="success">良好</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </DashboardSection>

        <CourseSummaryCards summaries={tenantRows} />

        {/* セキュリティ弱点・リスク分析（企業選択に連動） */}
        <DashboardSection
          title="セキュリティ弱点・リスク分析"
          description={
            <>
              <span className="font-medium text-foreground">{companyName}</span>
              ｜確認テストのカテゴリ別の不正解率（各受講の初回の回答）。個人が特定されないよう、回答した受講者が5人以上の分野だけを表示します。
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <WeaknessMeters
              categories={statsOf(corp)}
              emptyText="集計できる回答がまだありません（回答した受講者が5人以上の分野だけを表示します）。"
              renderAction={(c) =>
                c.category === weakest?.category && (
                  <Button
                    size="sm"
                    onClick={() => setShowUpsell(true)}
                    className="gap-2"
                  >
                    <Lightbulb className="size-3.5" />
                    追加対策を提案
                  </Button>
                )
              }
            />

            {/* アップセル提案メール（フワッと表示） */}
            {showUpsell && weakest && (
              <div className="flex flex-col gap-4 rounded-md border border-l-2 border-l-primary p-4 duration-300 animate-in fade-in slide-in-from-bottom-2">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-2">
                    <Mail className="size-4 shrink-0 text-muted-foreground" />
                    <div>
                      <p className="text-sm font-medium">
                        追加提案メール テンプレート
                      </p>
                      <p className="text-xs text-muted-foreground">
                        「{QUIZ_CATEGORY_LABEL[weakest.category]}
                        」の追加教育のご提案｜内容を確認・調整してから送ってください
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setShowUpsell(false)}
                    aria-label="閉じる"
                  >
                    <X className="size-4" />
                  </Button>
                </div>
                <div className="max-h-64 overflow-y-auto rounded-lg border bg-card p-4 text-sm leading-relaxed whitespace-pre-wrap text-foreground">
                  {upsellEmail}
                </div>
                <div className="flex items-center justify-end gap-2">
                  <span className="mr-auto text-xs text-muted-foreground">
                    本文をコピーして、お使いのメールソフトに貼り付けてください（この画面からは送信しません）。
                  </span>
                  <Link href="/admin/opportunities">
                    <Button variant="ghost" size="sm" className="gap-2">
                      <SquareKanban className="size-3.5" />
                      提案パイプラインで管理
                    </Button>
                  </Link>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={copyUpsellEmail}
                    className="gap-2"
                  >
                    {copied ? (
                      <>
                        <Check className="size-3.5 text-success" />
                        コピーしました
                      </>
                    ) : (
                      <>
                        <Copy className="size-3.5" />
                        メール本文をコピー
                      </>
                    )}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DashboardSection>

        <DeliverySummaryTable
          rows={summaries}
          description="全契約企業の配信ごとの完了人数と平均点です。受講者個人の記録は各社の管理者だけが見られます。"
        />
      </div>
    </div>
  );
}
