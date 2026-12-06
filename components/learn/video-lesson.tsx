"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ListChecks, Loader2, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { recordVideoAction, refreshVideoUrlAction } from "@/app/learn/actions";
import type { MyProgress } from "@/lib/dal/learner";
import type { VideoInfo } from "@/lib/dal/videos";
// 受講用の再生部品（video/ の部品。Remotion は読み込まない。video/docs/integration-guide.md）
import { LessonMp4Player, type LessonVideoEvent } from "@/video/src/player/mp4";
import { VideoSources } from "@/components/video-sources";
import { Mascot } from "@/components/mascot";

type Ranges = [number, number][];

/** サーバーに送る記録（部品の記録に、開いた・早送りしようとした・実際に再生した秒数を足したもの） */
type SendEvent =
  | (Exclude<LessonVideoEvent, { type: "seek_blocked" }> & { played_seconds?: number })
  | { type: "video_open"; position: number }
  | { type: "video_seek_blocked"; position: number; requested: number };

/** 早送りしようとした記録を送る間隔（つまみを動かし続けると何度も起きるため） */
const SEEK_REPORT_GAP_MS = 2000;

/**
 * 動画で受講する画面（V07）。MP4 を再生し、まだ見ていない位置への早送りはできない（部品が戻す）。
 * 視聴の記録はサーバーに送り、「最後まで見たか」はサーバー（DB の関数）の判定で決める。
 * 判定が「見終えた」になったら確認テストへ進める。
 * 管理者向けの視聴の記録のため、開いたこと・早送りしようとしたこと・実際に再生した時間も送る
 * （再生した時間は、再生を始めてから停止・途中の記録までの時間を画面で測る。サーバーが経過時間で上限をかける）。
 * 再生速度は部品が 1 倍に固定しているので送らない。
 */
export function VideoLesson({
  title,
  deliveryId,
  video,
  progress,
  homeHref,
  onProceed,
  sources,
}: {
  title: string;
  deliveryId: string;
  video: VideoInfo;
  progress: MyProgress;
  homeHref: string;
  onProceed: () => void;
  /** その版の出典（動画の下にクレジットと並べて出す） */
  sources?: { public: string[]; policy: string[] };
}) {
  const [completed, setCompleted] = useState(progress.videoCompleted);
  const [clientDone, setClientDone] = useState(false);
  const [error, setError] = useState<string | null>(
    progress.open ? null : "この配信は受付を終了しているため、視聴やテストの結果は記録されません",
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const last = useRef<{ position: number; ranges: Ranges; watched: number } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);
  // 実際に再生した時間：再生を始めた時刻と、まだ送っていない秒数
  const playingSince = useRef<number | null>(null);
  const lastSeekReport = useRef(0);
  const opened = useRef(false);
  const takePlayed = (keepPlaying: boolean) => {
    const now = Date.now();
    const sec = playingSince.current === null ? 0 : Math.max(0, (now - playingSince.current) / 1000);
    playingSince.current = keepPlaying && playingSince.current !== null ? now : null;
    return Math.min(Math.round(sec * 10) / 10, 86400);
  };

  // 再生用の URL は期限つき（1時間）。期限の前に取り直し、再生位置を保ったまま差し替える（部品が行う）
  const source = useMemo(
    () => ({
      src: video.url ?? "",
      chapters: video.chapters,
      duration: video.durationSec,
      ...(video.posterUrl ? { poster: video.posterUrl } : {}),
      refresh: {
        everySec: video.urlRefreshSec,
        fetch: async () => {
          const r = await refreshVideoUrlAction(deliveryId);
          if (!r.ok) {
            setError(r.error);
            return null;
          }
          if (r.id !== video.id) {
            setError("動画が新しくなりました。画面を開き直してください");
            return null;
          }
          return r.url;
        },
      },
    }),
    [video, deliveryId],
  );

  // 画面を開いたこと（開いた回数）。1回だけ
  useEffect(() => {
    if (opened.current || !progress.open || !video.url) return;
    opened.current = true;
    void recordVideoAction(deliveryId, { type: "video_open", position: 0 });
  }, [deliveryId, progress.open, video.url]);

  async function send(e: SendEvent) {
    if (!progress.open) return;
    const r = await recordVideoAction(deliveryId, e);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError(null);
    if (r.completed) setCompleted(true);
  }

  function onEvent(e: LessonVideoEvent) {
    if (e.type === "seek_blocked") {
      setNotice("まだ見ていない部分には進めません");
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      noticeTimer.current = setTimeout(() => setNotice(null), 3000);
      const now = Date.now();
      if (now - lastSeekReport.current >= SEEK_REPORT_GAP_MS) {
        lastSeekReport.current = now;
        void send({ type: "video_seek_blocked", position: e.position, requested: e.requested });
      }
      return;
    }
    if (e.type === "video_play") {
      playingSince.current = Date.now();
      void send(e);
      return;
    }
    if (e.type === "video_pause") {
      void send({ ...e, played_seconds: takePlayed(false) });
      return;
    }
    last.current = { position: e.position, ranges: e.ranges, watched: e.watched_seconds };
    void send({ ...e, played_seconds: takePlayed(e.reason !== "ended") });
  }

  /** 画面では見終えたのに、サーバーの判定がまだのとき：最後の記録をもう一度送る */
  async function recheck() {
    const l = last.current;
    if (!l) return;
    setChecking(true);
    await send({
      type: "video_progress",
      reason: "ended",
      position: l.position,
      furthest: l.position,
      ranges: l.ranges,
      watched_seconds: l.watched,
      chapters_done: [],
      completed: true,
    });
    setChecking(false);
  }

  const canProceed = completed || !progress.open;

  return (
    <div className="relative flex min-h-screen flex-col bg-slate-950 text-slate-100">
      {error && (
        <div role="alert" className="border-b border-warning/40 bg-warning/10 px-4 py-2 text-center text-xs text-warning sm:text-sm">
          {error}
        </div>
      )}
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 pt-4 pb-10 sm:px-6 sm:py-8">
        <div className="mb-4 flex items-center justify-between gap-2 text-xs text-slate-400">
          <Link href={homeHref} className="hover:text-slate-200">
            ← 受講する教材の一覧
          </Link>
          <span className="flex min-w-0 items-center gap-2">
            {/* 受講の開始（まだ1秒も見ていないとき） */}
            {progress.videoRanges.length === 0 && <Mascot pose="motivated" size="sm" onDark />}
            <span className="truncate">{title}</span>
          </span>
        </div>

        {video.url ? (
          <div className="relative">
            <LessonMp4Player
              source={source}
              initialRanges={progress.videoRanges}
              onEvent={onEvent}
              onComplete={() => setClientDone(true)}
              progressIntervalSec={30}
              className="text-sm text-slate-200"
            />
            {notice && (
              <p role="status" className="pointer-events-none absolute inset-x-0 top-3 mx-auto w-fit rounded bg-black/80 px-3 py-1.5 text-sm text-white">
                {notice}
              </p>
            )}
          </div>
        ) : (
          <p role="alert" className="rounded-md border border-slate-800 bg-slate-900 p-6 text-sm text-slate-300">
            動画を読み込めませんでした。時間をおいて開き直すか、管理者にお問い合わせください。
          </p>
        )}

        {/* クレジット（VOICEVOX の規約により、動画の最後に加えて受講画面にも表示する） */}
        {video.voiceCredit && <p className="mt-3 text-xs text-slate-400">ナレーション　{video.voiceCredit}</p>}
        {sources && (
          <div className="mt-2">
            <VideoSources sources={sources} tone="dark" />
          </div>
        )}

        <div className="mt-6 flex flex-col gap-3 border-t border-slate-800 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-slate-300">
            {completed ? (
              <span className="flex items-center gap-1.5 text-success">
                <CheckCircle2 className="size-4" />
                動画を最後まで見ました。確認テストに進めます
              </span>
            ) : clientDone && progress.open ? (
              "視聴の記録を確かめています…"
            ) : (
              "すべてのチャプターを見終えると、確認テストに進めます（まだ見ていない部分には進めません）"
            )}
          </p>
          <div className="flex gap-2">
            {clientDone && !completed && progress.open && (
              <Button variant="outline" size="sm" className="gap-1 border-slate-700 bg-transparent text-slate-200" disabled={checking} onClick={() => void recheck()}>
                {checking ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
                もう一度確かめる
              </Button>
            )}
            <Button size="sm" className="gap-1" disabled={!canProceed} onClick={onProceed}>
              <ListChecks className="size-3.5" />
              確認テストへ
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
