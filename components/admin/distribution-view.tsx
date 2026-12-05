"use client";

import { useRef, useState, useTransition } from "react";
import {
  Bell,
  CheckCircle2,
  MessageCircle,
  Hash,
  X,
  CalendarClock,
  BellRing,
  AlertTriangle,
  History,
  PlayCircle,
  Mail,
} from "lucide-react";

import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { StatRow } from "@/components/stat-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { completionRate } from "@/constants/distribution";
import {
  daysBetween,
  formatFullDate,
  parseDate,
  startOfDay,
} from "@/constants/accounts";
import { remindDeliveryAction, setDeliveryModeAction, setPassRateAction } from "@/app/admin/distribution/actions";
import { PASS_RATE_CHOICES, passRateText } from "@/lib/deck-rules";
import { MailLogDialog } from "@/components/admin/mail-log-dialog";
import { VideoWatchDialog } from "@/components/admin/video-watch-dialog";
import type { DistributionRecord } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

interface Toast {
  id: number;
  message: string;
}

/** 配信と進捗の表示。データは app/admin/distribution/page.tsx が DAL（RLS つき）から渡す */
export function DistributionView({
  rows,
  skippedToday = 0,
  passRate = null,
}: {
  rows: DistributionRecord[];
  skippedToday?: number;
  /** 自社の確認テストの合格基準（%）。OEM は null */
  passRate?: number | null;
}) {
  const ws = useWorkspace();
  const { isOem } = ws;
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Track which rows have just been reminded (brief visual confirmation).
  const [reminded, setReminded] = useState<Record<string, boolean>>({});
  const toastSeq = useRef(0);
  const [today] = useState(() => startOfDay(new Date()));
  const [logFor, setLogFor] = useState<{ id: string; title: string } | null>(null);
  const [watchFor, setWatchFor] = useState<{ id: string; title: string } | null>(null);
  const [sending, startSending] = useTransition();

  function pushToast(message: string) {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev, { id, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }

  function handleRemind(r: DistributionRecord) {
    const pending = r.total_count - r.completed_count;
    if (!confirm(`「${r.course_title}」の未修了の ${pending} 名に、新しい受講リンク付きのリマインドを送りますか？（メールアドレスのある人だけに届きます）`)) return;
      startSending(async () => {
        const res = await remindDeliveryAction(r.id);
        if (!res.ok) return pushToast(res.error);
        pushToast(
          `リマインドを ${res.sent} 通送りました` +
            (res.failed ? `（失敗 ${res.failed} 通：送信履歴で確認できます）` : "") +
            (res.noEmail ? `。メールアドレスのない ${res.noEmail} 名には送れていません` : ""),
        );
        setReminded((prev) => ({ ...prev, [r.id]: true }));
      });
  }

  function handleMode(r: DistributionRecord) {
    const next = r.learning_mode === "video" ? "slides" : "video";
    const label = next === "video" ? "動画" : "スライド";
    if (!confirm(`「${r.course_title}」の受講形式を${label}に変えますか？受講中の人も、確認テストに進むには${next === "video" ? "動画を最後まで見る" : "すべてのスライドを見る"}必要があります。`)) return;
    startSending(async () => {
      const res = await setDeliveryModeAction(r.id, next);
      pushToast(res.ok ? `受講形式を${label}にしました` : res.error);
    });
  }

  // Summary across all distributions.
  const totalLearners = rows.reduce((a, r) => a + r.total_count, 0);
  const totalDone = rows.reduce((a, r) => a + r.completed_count, 0);
  const overallRate = totalLearners
    ? Math.round((totalDone / totalLearners) * 100)
    : 0;
  const companyCount = new Set(rows.map((r) => r.corp)).size;
  const pendingTotal = totalLearners - totalDone;

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center gap-4 border-b bg-card px-6">
        <div>
          <h1 className="font-heading text-base font-semibold">
            {isOem ? "全社配信状況" : "配信と進捗"}
          </h1>
          <p className="text-xs text-muted-foreground">
            {isOem
              ? "全契約企業の配信状況・受講完了率"
              : `${ws.tenant?.name ?? ""} / グループ別の配信状況`}
          </p>
        </div>
        {passRate !== null && <PassRateSetting value={passRate} />}
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        {/* Summary cards */}
        <StatRow
          items={[
            { label: "配信中の教材（延べ）", value: `${rows.length} 件` },
            isOem
              ? { label: "配信先企業", value: `${companyCount} 社` }
              : { label: "未受講者", value: `${pendingTotal} 名` },
            {
              label: "全体受講完了率",
              value: `${overallRate}%`,
              sub: `${totalDone}/${totalLearners} 名`,
            },
          ]}
        />

        {skippedToday > 0 && (
          <p role="alert" className="mb-4 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-4 py-2 text-sm">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
            今日は1日のメール送信上限に達したため、自動リマインド {skippedToday} 件を送れませんでした。明日の自動リマインドで改めて送ります（急ぐ場合は明日以降に「リマインド送信」を押してください）。
          </p>
        )}

        {/* Distribution table */}
        <Card>
          <CardHeader>
            <CardTitle>配信状況一覧</CardTitle>
            <CardDescription>
              {isOem
                ? "教材ごとの配信先・受講完了率を確認できます。配信とリマインドは各社の管理者が行います。"
                : "配信した教材の受講完了率を確認し、未受講者へリマインドを送信できます。"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>教材名</TableHead>
                  {isOem && <TableHead>配信先企業</TableHead>}
                  <TableHead>対象グループ</TableHead>
                  <TableHead>配信日時</TableHead>
                  <TableHead>受講期限</TableHead>
                  <TableHead>通知</TableHead>
                  <TableHead className="min-w-[160px]">受講完了率</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => {
                  const rate = completionRate(r);
                  const pending = r.total_count - r.completed_count;
                  const done = pending === 0;
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">
                        {r.course_title}
                        {(r.learning_mode === "video" || r.has_video) && (
                          <span className="mt-0.5 flex items-center gap-1 text-xs font-normal text-muted-foreground">
                            {`受講形式：${r.learning_mode === "video" ? "動画" : "スライド"}${r.learning_mode === "video" && !r.has_video ? "（動画がないため、スライドで受講します）" : ""}`}
                            {!isOem && (r.has_video || r.learning_mode === "video") && (
                              <button
                                type="button"
                                className="text-primary underline-offset-2 hover:underline disabled:opacity-50"
                                disabled={sending}
                                onClick={() => handleMode(r)}
                              >
                                （{r.learning_mode === "video" ? "スライドに" : "動画に"}変える）
                              </button>
                            )}
                          </span>
                        )}
                      </TableCell>
                      {isOem && (
                        <TableCell className="text-muted-foreground">
                          {r.corp_name}
                        </TableCell>
                      )}
                      <TableCell>
                        <Badge variant="muted">{r.group}</Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {r.distributed_at}
                      </TableCell>
                      <TableCell>
                        <DueCell r={r} today={today} done={done} />
                      </TableCell>
                      <TableCell>
                        <span className="flex items-center gap-2">
                          {!isOem && <Mail className="size-4 text-muted-foreground" aria-label="メール" />}
                          {r.channels.includes("line") && (
                            <MessageCircle className="size-4 text-muted-foreground" />
                          )}
                          {r.channels.includes("slack") && (
                            <Hash className="size-4 text-primary" />
                          )}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-20 overflow-hidden rounded-sm bg-muted">
                            <div
                              className={`h-full rounded-sm transition-all ${
                                rate === 100 ? "bg-success" : "bg-primary"
                              }`}
                              style={{ width: `${rate}%` }}
                            />
                          </div>
                          <span
                            className={`text-sm font-medium ${
                              rate === 100 ? "text-success" : ""
                            }`}
                          >
                            {rate}%
                          </span>
                          <span className="text-xs text-muted-foreground">
                            ({r.completed_count}/{r.total_count})
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        {!isOem && (r.learning_mode === "video" || r.has_video) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="mr-2 gap-1"
                            onClick={() => setWatchFor({ id: r.id, title: r.course_title })}
                          >
                            <PlayCircle className="size-3.5" />
                            視聴の記録
                          </Button>
                        )}
                        {!isOem && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="mr-2 gap-1"
                            onClick={() => setLogFor({ id: r.id, title: r.course_title })}
                          >
                            <History className="size-3.5" />
                            送信履歴
                          </Button>
                        )}
                        {done ? (
                          <Badge variant="success">
                            <CheckCircle2 className="size-3" />
                            全員完了
                          </Badge>
                        ) : isOem ? (
                          <span className="text-xs text-muted-foreground">未修了 {pending} 名</span>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleRemind(r)}
                            disabled={reminded[r.id] || sending}
                            className="gap-2"
                          >
                            {reminded[r.id] ? (
                              <>
                                <CheckCircle2 className="size-3.5 text-success" />
                                送信済み
                              </>
                            ) : (
                              <>
                                <Bell className="size-3.5" />
                                リマインド送信
                              </>
                            )}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            </div>
          </CardContent>
        </Card>
      </div>

      <MailLogDialog delivery={logFor} onClose={() => setLogFor(null)} />
      <VideoWatchDialog delivery={watchFor} onClose={() => setWatchFor(null)} />

      {/* Toast notifications */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-4 rounded-md border bg-popover px-4 py-4 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-200 animate-in slide-in-from-right-4 fade-in"
          >
            <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-success/15 text-success">
              <Bell className="size-3.5" />
            </span>
            <p className="flex-1 leading-relaxed">{t.message}</p>
            <button
              onClick={() =>
                setToasts((prev) => prev.filter((x) => x.id !== t.id))
              }
              className="text-muted-foreground hover:text-foreground"
              aria-label="閉じる"
            >
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function DueCell({
  r,
  today,
  done,
}: {
  r: DistributionRecord;
  today: Date;
  done: boolean;
}) {
  const due = parseDate(r.due_on);
  const left = daysBetween(today, due);
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-center gap-2 text-sm whitespace-nowrap">
        <CalendarClock className="size-3.5 text-muted-foreground" />
        {formatFullDate(due)}
      </span>
      <span className="flex flex-wrap items-center gap-1">
        {done ? (
          <Badge variant="muted">完了</Badge>
        ) : left < 0 ? (
          <Badge variant="destructive">期限超過 {-left}日</Badge>
        ) : left <= 3 ? (
          <Badge variant="warning">
            {left === 0 ? "本日期限" : `あと${left}日`}
          </Badge>
        ) : (
          <Badge variant="muted">あと{left}日</Badge>
        )}
        {r.auto_remind && !done && (
          <span
            className="inline-flex items-center text-primary"
            title="期限3日前に未受講者へ自動リマインド"
            aria-label="自動リマインド設定済み"
          >
            <BellRing className="size-3.5" />
          </span>
        )}
      </span>
    </div>
  );
}

/** 確認テストの合格基準（会社ごと。T11）。変えるとこれから受けるテストに使われる */
function PassRateSetting({ value }: { value: number }) {
  const [rate, setRate] = useState(value);
  const [msg, setMsg] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  function change(next: number) {
    const prev = rate;
    setRate(next);
    setMsg(null);
    startSaving(async () => {
      const r = await setPassRateAction(next);
      if (r.ok) setMsg("保存しました");
      else {
        setRate(prev);
        setMsg(r.error);
      }
    });
  }
  return (
    <div className="ml-auto flex items-center gap-2 text-sm">
      <label htmlFor="pass-rate" className="text-muted-foreground">
        確認テストの合格基準
      </label>
      <select
        id="pass-rate"
        value={rate}
        disabled={saving}
        onChange={(e) => change(Number(e.target.value))}
        className="h-8 rounded-md border bg-background px-2 text-sm"
      >
        {PASS_RATE_CHOICES.map((c) => (
          <option key={c} value={c}>
            {passRateText(c)}
          </option>
        ))}
      </select>
      <span role="status" className="w-28 text-xs text-muted-foreground">
        {saving ? "保存しています…" : msg}
      </span>
    </div>
  );
}
