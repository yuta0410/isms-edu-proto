"use client";

import { useState } from "react";
import {
  ArrowRight,
  ArrowLeft,
  Mail,
  ShieldAlert,
  CalendarClock,
  Copy,
  Check,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { StatRow } from "@/components/stat-row";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { DemoDataBadge, DemoDataNote } from "@/components/demo-data-note";
import { DEMO_MODE } from "@/lib/demo/mode";
import { OemOnly } from "@/components/oem-only";
import {
  OPPORTUNITIES,
  STAGES,
  formatYen,
  parseDate,
  formatFullDate,
  type Opportunity,
  type OpportunityStage,
} from "@/constants/accounts";
import { getWeakness } from "@/constants/evidence";
import { tenantName } from "@/constants/tenants";
import { RECORDING_OPPORTUNITIES } from "@/constants/recording-samples";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/empty-state";

// 操作マニュアル動画の録画用のビルドか（ビルドのときに値が埋め込まれ、本番のビルドでは false の分岐ごと消える）
const RECORDING = process.env.NEXT_PUBLIC_MANUAL_RECORDING === "1";

const STAGE_STYLE: Record<OpportunityStage, { dot: string; column: string }> = {
  not_proposed: { dot: "bg-muted-foreground/50", column: "bg-muted/40" },
  proposing: {
    dot: "bg-warning",
    column: "bg-warning/3",
  },
  won: {
    dot: "bg-success",
    column: "bg-success/3",
  },
};

export default function OpportunitiesPage() {
  return (
    <OemOnly>
      <PipelineView />
    </OemOnly>
  );
}

function PipelineView() {
  // デモ用データ（D2）：段階の移動は画面の中だけで、保存しない。
  // 提案の表は DB にまだないため、デモ環境（NEXT_PUBLIC_DEMO_MODE）以外では0件として扱う。
  // 操作マニュアル動画の録画用のビルド（NEXT_PUBLIC_MANUAL_RECORDING=1）だけ、サンプルの会社の見本を出す
  const [items, setItems] = useState<Opportunity[]>(
    DEMO_MODE ? OPPORTUNITIES : RECORDING ? RECORDING_OPPORTUNITIES : [],
  );
  const [emailFor, setEmailFor] = useState<Opportunity | null>(null);
  const [copied, setCopied] = useState(false);

  function move(id: string, dir: 1 | -1) {
    setItems((prev) =>
      prev.map((o) => {
        if (o.id !== id) return o;
        const idx = STAGES.findIndex((s) => s.id === o.stage);
        const next =
          STAGES[Math.min(STAGES.length - 1, Math.max(0, idx + dir))];
        return { ...o, stage: next.id };
      }),
    );
  }

  async function copyEmail(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* clipboard may be unavailable; ignore in prototype */
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  const total = (stage: OpportunityStage) =>
    items
      .filter((o) => o.stage === stage)
      .reduce((a, o) => a + o.amount_yen, 0);
  const openAmount = total("not_proposed") + total("proposing");
  const emailText = emailFor
    ? (emailFor.email ?? getWeakness(emailFor.tenant_id).upsell.email)
    : "";
  const nameOf = (o: Opportunity) => o.tenant_name ?? tenantName(o.tenant_id);

  if (!DEMO_MODE && !RECORDING) {
    return (
      <div className="min-h-screen">
        <header className="flex h-16 items-center gap-4 border-b bg-card px-6">
          <div>
            <h1 className="font-heading text-base font-semibold">
              提案パイプライン
            </h1>
            <p className="text-xs text-muted-foreground">
              弱点分析・審査スケジュールから生まれた追加コンサル提案の進捗
            </p>
          </div>
        </header>
        <div className="mx-auto max-w-6xl px-6 py-6">
          <EmptyState className="border-y py-4">まだ提案はありません。</EmptyState>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center gap-4 border-b bg-card px-6">
        <div>
          <h1 className="flex items-center gap-2 font-heading text-base font-semibold">
            提案パイプライン
            <DemoDataBadge />
          </h1>
          <p className="text-xs text-muted-foreground">
            弱点分析・審査スケジュールから生まれた追加コンサル提案の進捗
          </p>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        <DemoDataNote>
          {RECORDING
            ? "操作説明用の見本の提案です。提案がまだないときは「まだ提案はありません。」と表示されます。段階の移動は保存されず、再読み込みで元に戻ります。"
            : "提案・金額・企業は見本で、実際の契約企業の弱点分析とはつながっていません。段階の移動は保存されず、再読み込みで元に戻ります。"}
        </DemoDataNote>
        <StatRow
          items={[
            {
              label: "進行中の提案",
              value: `${items.filter((o) => o.stage !== "won").length} 件`,
            },
            { label: "見込み金額（未提案＋提案中）", value: formatYen(openAmount) },
            { label: "受注金額", value: formatYen(total("won")) },
          ]}
        />

        {/* Kanban */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {STAGES.map((stage, stageIdx) => {
            const cards = items.filter((o) => o.stage === stage.id);
            const style = STAGE_STYLE[stage.id];
            return (
              <section
                key={stage.id}
                aria-label={stage.label}
                className={cn(
                  "flex flex-col gap-4 rounded-md p-4",
                  style.column,
                )}
              >
                <div className="flex items-center justify-between px-1">
                  <h2 className="flex items-center gap-2 text-sm font-semibold">
                    <span className={cn("size-2 rounded-full", style.dot)} />
                    {stage.label}
                    <Badge variant="muted">{cards.length}</Badge>
                  </h2>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {formatYen(total(stage.id))}
                  </span>
                </div>

                {cards.map((o) => (
                  <article
                    key={o.id}
                    className="flex flex-col gap-2 rounded-lg border bg-card p-4 shadow-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-medium text-muted-foreground">
                        {nameOf(o)}
                      </p>
                      {o.source === "weakness" ? (
                        <Badge variant="destructive">
                          <ShieldAlert className="size-3" />
                          弱点分析
                        </Badge>
                      ) : (
                        <Badge variant="default">
                          <CalendarClock className="size-3" />
                          審査起点
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm leading-snug font-medium">
                      {o.title}
                    </p>
                    {o.weak_category && (
                      <p className="text-xs text-muted-foreground">
                        根拠：{o.weak_category}（不正解率 {o.incorrect_rate}%）
                      </p>
                    )}
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold tabular-nums">
                        {formatYen(o.amount_yen)}
                      </span>
                      <span className="text-muted-foreground">
                        起票 {formatFullDate(parseDate(o.created_on))}
                      </span>
                    </div>
                    <p className="rounded-md bg-muted/60 px-2 py-1 text-xs">
                      次のアクション：{o.next_action}
                    </p>
                    <div className="flex items-center gap-2 border-t pt-2">
                      {o.source === "weakness" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="gap-1"
                          onClick={() => {
                            setCopied(false);
                            setEmailFor(o);
                          }}
                        >
                          <Mail className="size-3.5" />
                          提案メール
                        </Button>
                      )}
                      <div className="ml-auto flex gap-1">
                        {stageIdx > 0 && (
                          <Button
                            variant="outline"
                            size="icon-sm"
                            onClick={() => move(o.id, -1)}
                            aria-label={`${STAGES[stageIdx - 1].label}に戻す`}
                            title={`${STAGES[stageIdx - 1].label}に戻す`}
                          >
                            <ArrowLeft className="size-3.5" />
                          </Button>
                        )}
                        {stageIdx < STAGES.length - 1 && (
                          <Button
                            size="sm"
                            className="gap-1"
                            onClick={() => move(o.id, 1)}
                          >
                            {STAGES[stageIdx + 1].label}へ
                            <ArrowRight className="size-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </article>
                ))}

                {cards.length === 0 && (
                  <p className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
                    該当する提案はありません
                  </p>
                )}
              </section>
            );
          })}
        </div>
      </div>

      {/* 提案メール（ダッシュボードの弱点分析と同じテンプレート） */}
      <Dialog open={!!emailFor} onOpenChange={(o) => !o && setEmailFor(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Mail className="size-4 text-primary" />
              追加提案メール テンプレート
            </DialogTitle>
            <DialogDescription>
              {emailFor &&
                `${nameOf(emailFor)}｜${emailFor.title}`}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-72 overflow-y-auto rounded-lg border bg-muted/30 p-4 text-sm leading-relaxed whitespace-pre-wrap">
            {emailText}
          </div>
          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={() => copyEmail(emailText)}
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
        </DialogContent>
      </Dialog>
    </div>
  );
}
