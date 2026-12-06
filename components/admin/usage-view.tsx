import Link from "next/link";
import { Download } from "lucide-react";

import { StatRow } from "@/components/stat-row";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { TenantUsageRow, UsageBreakdown, UsageBreakdownRow } from "@/lib/dal/ai-usage";
import { FEATURE_LABELS, toJpy, type Period } from "@/lib/usage-report";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/empty-state";

/** 選んだ企業の値（運営は "ops"） */
export const OPS_KEY = "ops";

const n = (v: number) => v.toLocaleString("ja-JP");
const usd = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: v > 0 && v < 0.01 ? 4 : 2 })}`;
const yen = (v: number, rate: number) => `約 ${toJpy(v, rate).toLocaleString("ja-JP")} 円`;

function query(period: Period, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({ period: period.kind, ...(period.kind === "custom" ? { from: period.fromDate, to: period.toDate } : {}), ...extra });
  return q.toString();
}

/** OEM の「API 使用量」。データは app/admin/usage/page.tsx が DAL（RLS つき）から渡す */
export function UsageScreen({
  period,
  rate,
  rows,
  selected,
  breakdown,
  unpricedModels,
  source,
  renders = [],
  renderUsdPerHour = 0,
}: {
  period: Period;
  rate: number;
  rows: TenantUsageRow[];
  /** 選んだ企業（null は未選択。"ops" は運営） */
  selected: string | null;
  breakdown: UsageBreakdown | null;
  unpricedModels: string[];
  source: { url: string; checkedOn: string };
  /** 動画の書き出し（企業ごと。tenantId が null は OEM・運営の分） */
  renders?: { tenantId: string | null; renders: number; failedRenders: number; renderSeconds: number }[];
  /** 書き出し1時間あたりの料金の見込み（ドル。設定 RENDER_COST_USD_PER_HOUR） */
  renderUsdPerHour?: number;
}) {
  const total = rows.reduce(
    (a, r) => ({ calls: a.calls + r.calls, tokens: a.tokens + r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens, usd: a.usd + r.costUsd }),
    { calls: 0, tokens: 0, usd: 0 },
  );
  const selectedRow = selected ? rows.find((r) => (r.tenantId ?? OPS_KEY) === selected) ?? null : null;
  const tabs: { kind: Period["kind"]; label: string }[] = [
    { kind: "this", label: "今月" },
    { kind: "last", label: "先月" },
    { kind: "custom", label: "任意の期間" },
  ];

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-6">
        <div>
          <h1 className="font-heading text-base font-semibold">API 使用量</h1>
          <p className="text-xs text-muted-foreground">企業ごとの Claude API の使用量と料金の見込み</p>
        </div>
        <a href={`/api/usage/csv?${query(period)}`} download>
          <Button size="sm" variant="outline" className="gap-2">
            <Download className="size-3.5" />
            CSV で書き出す
          </Button>
        </a>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <nav aria-label="期間" className="flex gap-1">
            {tabs.map((t) => (
              <Link
                key={t.kind}
                href={t.kind === "custom" ? `/admin/usage?${query({ ...period, kind: "custom" })}` : `/admin/usage?period=${t.kind}`}
                aria-current={period.kind === t.kind ? "page" : undefined}
                className={cn(
                  "rounded-md border px-3 py-1.5 text-sm",
                  period.kind === t.kind ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
                )}
              >
                {t.label}
              </Link>
            ))}
          </nav>
          <form method="get" action="/admin/usage" className="flex flex-wrap items-end gap-2 text-sm">
            <input type="hidden" name="period" value="custom" />
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">開始日</span>
              <input type="date" name="from" defaultValue={period.fromDate} required className="h-8 rounded-md border bg-card px-2" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">終了日</span>
              <input type="date" name="to" defaultValue={period.toDate} required className="h-8 rounded-md border bg-card px-2" />
            </label>
            <Button type="submit" size="sm" variant="outline">表示</Button>
          </form>
        </div>

        <p className="mb-4 text-sm text-muted-foreground">
          {`期間：${period.fromDate} 〜 ${period.toDate}（日本時間）`}
        </p>

        <StatRow
          items={[
            { label: "API 呼び出し", value: n(total.calls), sub: "回" },
            { label: "トークン数（合計）", value: n(total.tokens) },
            { label: "料金の見込み", value: usd(total.usd), sub: yen(total.usd, rate) },
          ]}
        />

        {unpricedModels.length > 0 && (
          <p role="alert" className="mb-4 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
            単価未設定のモデルがあります（{unpricedModels.join("、")}）。このモデルの分は料金の見込みに入っていません。
          </p>
        )}

        <section className="mb-8">
          <h2 className="mb-2 text-sm font-semibold">企業ごとの使用量</h2>
          <div className="overflow-x-auto rounded-md border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>企業</TableHead>
                  <TableHead className="text-right">教材の生成</TableHead>
                  <TableHead className="text-right">API 呼び出し</TableHead>
                  <TableHead className="text-right">失敗</TableHead>
                  <TableHead className="text-right">入力</TableHead>
                  <TableHead className="text-right">出力</TableHead>
                  <TableHead className="text-right">キャッシュ（読み／書き）</TableHead>
                  <TableHead className="text-right">見込み（ドル）</TableHead>
                  <TableHead className="text-right">見込み（円）</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const key = r.tenantId ?? OPS_KEY;
                  return (
                    <TableRow key={key} aria-selected={key === selected} className={cn(key === selected && "bg-muted")}>
                      <TableCell>
                        <Link href={`/admin/usage?${query(period, { tenant: key })}`} className="font-medium text-primary hover:underline">
                          {r.tenantName}
                        </Link>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{n(r.generations)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {n(r.calls)}
                        {r.retries > 0 && <span className="ml-1 text-xs text-muted-foreground">（作り直し {n(r.retries)}）</span>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{n(r.failedCalls)}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(r.inputTokens)}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(r.outputTokens)}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(r.cacheReadTokens)}／{n(r.cacheWriteTokens)}</TableCell>
                      <TableCell className="text-right tabular-nums">{usd(r.costUsd)}</TableCell>
                      <TableCell className="text-right tabular-nums">{toJpy(r.costUsd, rate).toLocaleString("ja-JP")}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            企業名を選ぶと、機能別・モデル別・日別の内訳が出ます。「運営」は OEM・運営の操作（標準教材の作成など）の分です。
            「教材の生成」は作り直しを含めて1回と数えます（月の上限と同じ数え方。上限は失敗した生成を数えません）。
          </p>
        </section>

        <section className="mb-8" aria-label="動画の書き出し">
          <h2 className="mb-2 text-sm font-semibold">動画の書き出し</h2>
          {renders.length === 0 ? (
            <EmptyState>この期間の書き出しはありません。</EmptyState>
          ) : (
            <div className="overflow-x-auto rounded-md border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>企業</TableHead>
                    <TableHead className="text-right">書き出し</TableHead>
                    <TableHead className="text-right">失敗</TableHead>
                    <TableHead className="text-right">書き出し時間</TableHead>
                    <TableHead className="text-right">見込み（ドル）</TableHead>
                    <TableHead className="text-right">見込み（円）</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {renders.map((r) => {
                    const cost = (r.renderSeconds / 3600) * renderUsdPerHour;
                    const name = r.tenantId === null ? "運営" : (rows.find((x) => x.tenantId === r.tenantId)?.tenantName ?? "（不明な企業）");
                    return (
                      <TableRow key={r.tenantId ?? OPS_KEY}>
                        <TableCell className="font-medium">{name}</TableCell>
                        <TableCell className="text-right tabular-nums">{n(r.renders)}</TableCell>
                        <TableCell className="text-right tabular-nums">{n(r.failedRenders)}</TableCell>
                        <TableCell className="text-right tabular-nums">{`${(r.renderSeconds / 60).toLocaleString("ja-JP", { maximumFractionDigits: 1 })} 分`}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(cost)}</TableCell>
                        <TableCell className="text-right tabular-nums">{toJpy(cost, rate).toLocaleString("ja-JP")}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            {`完了・失敗した日で数えます。書き出し時間は完了した分だけです。Google Cloud の料金の見込みは、書き出し1時間あたり ${usd(renderUsdPerHour)}（設定 RENDER_COST_USD_PER_HOUR）で計算しています。実際の請求額は Google Cloud の管理画面で確かめてください。`}
          </p>
        </section>

        {selected && (
          <section className="mb-8" aria-label="内訳">
            <h2 className="mb-2 text-sm font-semibold">
              {`${selectedRow ? selectedRow.tenantName : "選んだ企業"} の内訳`}
            </h2>
            {!selectedRow || !breakdown ? (
              <p className="text-sm text-muted-foreground">この企業は見られません。</p>
            ) : breakdown.day.length === 0 ? (
              <EmptyState>この期間の使用はありません。</EmptyState>
            ) : (
              <div className="grid gap-6 lg:grid-cols-2">
                <BreakdownTable title="機能別" rows={breakdown.feature} label={(k) => FEATURE_LABELS[k] ?? k} rate={rate} />
                <BreakdownTable title="モデル別" rows={breakdown.model} label={(k) => k} rate={rate} />
                <div className="lg:col-span-2">
                  <BreakdownTable title="日別" rows={breakdown.day} label={(k) => k} rate={rate} />
                </div>
              </div>
            )}
          </section>
        )}

        <section className="border-t pt-4 text-xs text-muted-foreground">
          <p>
            料金はすべて<strong>見込み</strong>です。呼び出した時点の単価（
            <a href={source.url} target="_blank" rel="noreferrer" className="underline">Anthropic の料金ページ</a>
            、{source.checkedOn} 確認）とトークン数から計算しています。実際の請求額は Anthropic の管理画面で確かめてください。
          </p>
          <p className="mt-1">円は 1ドル = {rate} 円（設定 AI_USD_JPY）で計算しています。プロンプトや AI の返答の中身は記録していません。</p>
        </section>
      </div>
    </div>
  );
}

function BreakdownTable({
  title,
  rows,
  label,
  rate,
}: {
  title: string;
  rows: UsageBreakdownRow[];
  label: (key: string) => string;
  rate: number;
}) {
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold text-muted-foreground">{title}</h3>
      <div className="overflow-x-auto rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{title.replace("別", "")}</TableHead>
              <TableHead className="text-right">呼び出し</TableHead>
              <TableHead className="text-right">入力</TableHead>
              <TableHead className="text-right">出力</TableHead>
              <TableHead className="text-right">キャッシュ（読み／書き）</TableHead>
              <TableHead className="text-right">見込み</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.key}>
                <TableCell>{label(r.key)}</TableCell>
                <TableCell className="text-right tabular-nums">{n(r.calls)}</TableCell>
                <TableCell className="text-right tabular-nums">{n(r.inputTokens)}</TableCell>
                <TableCell className="text-right tabular-nums">{n(r.outputTokens)}</TableCell>
                <TableCell className="text-right tabular-nums">{n(r.cacheReadTokens)}／{n(r.cacheWriteTokens)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {usd(r.costUsd)}
                  <span className="ml-1 text-xs text-muted-foreground">（{toJpy(r.costUsd, rate).toLocaleString("ja-JP")} 円）</span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
