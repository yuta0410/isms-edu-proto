// 視聴の記録とイベント（再生のしかたに関係なく共通）。Remotion は読み込まない
"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  advance,
  chapterProgress,
  clampSeek,
  isComplete,
  restoreWatch,
  type ChapterProgress,
  type WatchChapter,
  type WatchRange,
  type WatchState,
} from "./watch.ts";

/** 親の画面に知らせるイベント。type は learning_events.event_type に合わせてある */
export type LessonVideoEvent =
  | { type: "video_play"; position: number }
  | { type: "video_pause"; position: number; watched_seconds: number }
  | {
      type: "video_progress";
      /** interval：再生中の定期報告／chapter：チャプターを見終えた／ended：最後まで再生した／leave：画面を離れる */
      reason: "interval" | "chapter" | "ended" | "leave";
      position: number;
      furthest: number;
      ranges: WatchRange[];
      watched_seconds: number;
      chapters_done: number[];
      /** reason が chapter のとき、見終えたチャプターの番号（0始まり） */
      chapter?: number;
      /** すべてのチャプターを見終えた（= 確認テストに進める） */
      completed: boolean;
    }
  /** まだ見ていない位置へ進もうとして、戻した（記録は任意。画面に「まだ見ていない部分には進めません」と出す用） */
  | { type: "seek_blocked"; requested: number; position: number };

/** 受講用の再生部品に共通の props */
export type WatchProps = {
  /** 前回までの視聴済みの範囲（DB に保存した最新の ranges）。続きから見られる */
  initialRanges?: WatchRange[] | null;
  /** 視聴ログのイベント。親が learning_events に保存する */
  onEvent?: (e: LessonVideoEvent) => void;
  /** すべてのチャプターを見終えたとき（1回だけ）。確認テストのボタンを出す */
  onComplete?: () => void;
  /** 再生中の定期報告の間隔（秒）。既定 30 秒 */
  progressIntervalSec?: number;
  showChapters?: boolean;
  style?: CSSProperties;
  className?: string;
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const fmt = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
const watchedSeconds = (s: WatchState) => r1(s.ranges.reduce((a, [x, y]) => a + (y - x), 0));

/** 再生のしかたに関係なく使う、視聴の記録とイベント */
export const useWatchTracker = (
  chapters: WatchChapter[],
  initialRanges: WatchRange[] | null | undefined,
  onEvent: WatchProps["onEvent"],
  onComplete: WatchProps["onComplete"],
  intervalSec: number,
) => {
  const state = useRef<WatchState>(restoreWatch({ ranges: initialRanges ?? [] }));
  const last = useRef(0);
  const lastReport = useRef(0);
  const done = useRef(
    new Set(
      chapterProgress(state.current, chapters)
        .filter((c) => c.done)
        .map((c) => c.index),
    ),
  );
  const completed = useRef(isComplete(state.current, chapters));
  const [progress, setProgress] = useState<ChapterProgress[]>(() =>
    chapterProgress(state.current, chapters),
  );
  const [furthest, setFurthest] = useState(state.current.furthest);
  const cb = useRef({ onEvent, onComplete });
  cb.current = { onEvent, onComplete };

  const report = useCallback(
    (reason: "interval" | "chapter" | "ended" | "leave", position: number, chapter?: number) => {
      const s = state.current;
      cb.current.onEvent?.({
        type: "video_progress",
        reason,
        position: r1(position),
        furthest: r1(s.furthest),
        ranges: s.ranges,
        watched_seconds: watchedSeconds(s),
        chapters_done: [...done.current].sort((a, b) => a - b),
        ...(chapter != null ? { chapter } : {}),
        completed: completed.current,
      });
      lastReport.current = position;
    },
    [],
  );

  /** 再生位置が動いたとき。進んでよくない位置なら、戻す先を返す */
  const onTime = useCallback(
    (t: number, playing: boolean): number | null => {
      const check = clampSeek(state.current, t);
      if (!check.allowed) {
        cb.current.onEvent?.({ type: "seek_blocked", requested: r1(t), position: r1(check.to) });
        last.current = check.to;
        return check.to;
      }
      const next = advance(state.current, last.current, t);
      last.current = t;
      if (next === state.current) return null;
      state.current = next;
      setFurthest(next.furthest);
      const prog = chapterProgress(next, chapters);
      setProgress(prog);
      for (const c of prog)
        if (c.done && !done.current.has(c.index)) {
          done.current.add(c.index);
          if (!completed.current && isComplete(next, chapters)) completed.current = true;
          report("chapter", t, c.index);
          if (completed.current) cb.current.onComplete?.();
        }
      if (playing && t - lastReport.current >= intervalSec) report("interval", t);
      return null;
    },
    [chapters, intervalSec, report],
  );

  /** シークのとき（再生位置を記録には足さない） */
  const onJump = useCallback((t: number) => {
    last.current = t;
    lastReport.current = Math.min(lastReport.current, t);
  }, []);

  const onPlay = useCallback(
    (t: number) => cb.current.onEvent?.({ type: "video_play", position: r1(t) }),
    [],
  );
  const onPause = useCallback(
    (t: number) =>
      cb.current.onEvent?.({
        type: "video_pause",
        position: r1(t),
        watched_seconds: watchedSeconds(state.current),
      }),
    [],
  );

  return { state, progress, furthest, onTime, onJump, onPlay, onPause, report, completed };
};

export type WatchTracker = ReturnType<typeof useWatchTracker>;

export type ViewProps<S> = {
  source: S;
  start: number;
  w: WatchTracker;
  seekRef: React.MutableRefObject<(t: number) => void>;
  posRef: React.MutableRefObject<number>;
};

/** 動画の下のチャプター一覧と、画面を離れるときの報告。video に動画の部分を渡す */
export const WatchShell: React.FC<
  WatchProps & {
    chapters: WatchChapter[];
    video: (v: {
      start: number;
      w: WatchTracker;
      seekRef: React.MutableRefObject<(t: number) => void>;
      posRef: React.MutableRefObject<number>;
    }) => ReactNode;
  }
> = ({
  chapters,
  video,
  initialRanges,
  onEvent,
  onComplete,
  progressIntervalSec = 30,
  showChapters = true,
  style,
  className,
}) => {
  const w = useWatchTracker(chapters, initialRanges, onEvent, onComplete, progressIntervalSec);
  const seekRef = useRef<(t: number) => void>(() => {});
  const posRef = useRef(0);
  const [start] = useState(() => w.state.current.furthest);
  const report = w.report;

  // 画面を離れるときに、最後の位置を知らせる
  useEffect(() => {
    const leave = () => report("leave", posRef.current);
    const onHide = () => document.visibilityState === "hidden" && leave();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", leave);
    };
  }, [report]);

  return (
    <div className={className} style={style}>
      {video({ start, w, seekRef, posRef })}
      {showChapters && (
        <ol style={{ listStyle: "none", margin: "8px 0 0", padding: 0, fontSize: 14 }}>
          {w.progress.map((c) => {
            const reachable = c.start <= w.furthest + 1;
            return (
              <li key={c.index}>
                <button
                  type="button"
                  disabled={!reachable}
                  onClick={() => seekRef.current(c.start)}
                  aria-label={`${c.title}（${c.done ? "視聴済み" : reachable ? "視聴中" : "まだ見ていません"}）`}
                  style={{
                    all: "unset",
                    cursor: reachable ? "pointer" : "not-allowed",
                    opacity: reachable ? 1 : 0.45,
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    minHeight: 40,
                    width: "100%",
                  }}
                >
                  <span aria-hidden style={{ width: 18, textAlign: "center" }}>
                    {c.done ? "✓" : reachable ? "▶" : "・"}
                  </span>
                  <span style={{ fontVariantNumeric: "tabular-nums", opacity: 0.6 }}>
                    {fmt(c.start)}
                  </span>
                  <span>{c.title}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
};
