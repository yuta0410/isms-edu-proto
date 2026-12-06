"use client";

import { useCallback, useEffect, useState } from "react";
import { Clapperboard, Loader2 } from "lucide-react";

import { listRenderJobsAction, requestRenderAction } from "@/app/admin/courses/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RenderJobRow, RenderStatus } from "@/lib/dal/render-jobs";
import { Mascot } from "@/components/mascot";

const STATUS: Record<RenderStatus, { label: string; variant: "info" | "warning" | "success" | "destructive" }> = {
  queued: { label: "待ち", variant: "info" },
  rendering: { label: "書き出し中", variant: "warning" },
  succeeded: { label: "完了", variant: "success" },
  failed: { label: "失敗", variant: "destructive" },
};

const MAX_RETRY_NOTE = "10回続けて混み合っているときは失敗になります";

const when = (iso: string) =>
  new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * 「動画にする」：承認済みの今の版から、書き出し用のサーバーに動画の書き出しを依頼する（AI は使わない）。
 * 依頼の状態（待ち・書き出し中・完了・失敗）を出し、進んでいる間は15秒ごとに読み直す
 */
export function RenderPanel({
  versionId,
  canRequest,
  onFinished,
}: {
  versionId: string;
  /** 承認済みの今の版か（古い版・下書きは依頼できない） */
  canRequest: boolean;
  /** 書き出しが終わったとき（動画の一覧を読み直す） */
  onFinished?: () => void;
}) {
  const [state, setState] = useState<{ available: boolean; jobs: RenderJobRow[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback(
    (next: { available: boolean; jobs: RenderJobRow[] }) => {
      setState((prev) => {
        const wasActive = prev?.jobs.some((j) => j.status === "queued" || j.status === "rendering");
        const nowActive = next.jobs.some((j) => j.status === "queued" || j.status === "rendering");
        if (wasActive && !nowActive) onFinished?.();
        return next;
      });
    },
    [onFinished],
  );
  const load = useCallback(async () => apply(await listRenderJobsAction(versionId)), [versionId, apply]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const next = await listRenderJobsAction(versionId);
      if (alive) apply(next);
    })();
    return () => {
      alive = false;
    };
  }, [versionId, apply]);

  const active = state?.jobs.find((j) => j.status === "queued" || j.status === "rendering") ?? null;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [active, load]);

  async function request() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await requestRenderAction(versionId);
      if (!res.ok || res.error) setError(res.error ?? "依頼できませんでした");
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!state) return null;
  const latest = state.jobs[0] ?? null;
  return (
    <section className="flex flex-col gap-2 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <span className="font-medium">動画の書き出し</span>
          {latest && (
            <>
              <Badge variant={STATUS[latest.status].variant} className="ml-2">
                {latest.attempt !== null ? "順番待ち" : STATUS[latest.status].label}
              </Badge>
              <span className="ml-2 text-xs text-muted-foreground">
                {`依頼 ${when(latest.createdAt)}${latest.finishedAt ? `・終了 ${when(latest.finishedAt)}` : ""}${latest.renderSeconds != null ? `・書き出し ${Math.round(latest.renderSeconds)} 秒` : ""}`}
              </span>
            </>
          )}
        </div>
        {canRequest && state.available && (
          <Button size="sm" className="gap-1" disabled={busy || !!active} onClick={() => void request()}>
            {busy || active ? <Loader2 className="size-3.5 animate-spin" /> : <Clapperboard className="size-3.5" />}
            {active ? "書き出し中" : latest?.status === "succeeded" ? "動画を作り直す" : "動画にする"}
          </Button>
        )}
      </div>
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        {/* 動画の書き出し中 */}
        {state.available && canRequest && active && <Mascot pose="face-thinking" size="sm" />}
        {!state.available
          ? "動画の書き出し用のサーバーが、まだ設定されていません。"
          : !canRequest
            ? "動画にできるのは、承認済みの今の版だけです。"
            : active
              ? "書き出しには数分〜十数分かかります。終わると依頼した人にメールでお知らせします（この画面を閉じても続きます）。"
              : "スライドと同じ版（文章・ナレーションの台本）から動画を作ります。AI での生成は行いません。同時に書き出せるのは1社1本までです。"}
      </p>
      {latest?.attempt != null && (
        <p className="text-xs text-warning">
          {`書き出し用のサーバーが混み合っているため、順番を待っています（${latest.attempt}回目。${
            latest.retryAt ? `${new Date(latest.retryAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} ごろ` : "まもなく"
          }自動で依頼し直します。${MAX_RETRY_NOTE}）`}
        </p>
      )}
      {latest?.status === "failed" && latest.error && <p className="text-xs text-destructive">{`失敗の内容：${latest.error}`}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
