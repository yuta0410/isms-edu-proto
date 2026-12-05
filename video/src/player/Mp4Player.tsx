// V07：書き出した MP4 を <video> で再生する受講用の部品（おすすめ。docs/playback-options.md）
// 早送りの禁止・チャプター単位の視聴済み判定・視聴ログのイベントは tracker.tsx と共通
// Remotion を読み込まないので、受講画面が重くならない
"use client";

import { useEffect, useMemo, useRef } from "react";
import { WatchShell, type ViewProps, type WatchProps } from "./tracker.tsx";
import { keepSourceFresh, type SourceRefresh } from "./refresh.ts";
import { clampSeek, type WatchChapter } from "./watch.ts";

export type Mp4Source = {
  kind: "mp4";
  /** MP4 の URL（書き出した out/<動画ID>.mp4 をストレージに置いたもの） */
  src: string;
  /** out/<動画ID>.chapters.json の chapters */
  chapters: WatchChapter[];
  /** 動画の長さ（秒）。chapters.json の total_seconds */
  duration: number;
  /** 再生前に出す画像（out/<動画ID>-start.png など）。なければ黒 */
  poster?: string;
  /** 署名付き URL を期限の前に取り直す（再生位置は保つ）。なければ取り直さない */
  refresh?: SourceRefresh;
};

export type LessonMp4PlayerProps = WatchProps & {
  source: Omit<Mp4Source, "kind"> & { kind?: "mp4" };
};

export const LessonMp4Player: React.FC<LessonMp4PlayerProps> = ({ source, ...rest }) => {
  const chapters = useMemo(
    () => source.chapters.map(({ index, title, start, end }) => ({ index, title, start, end })),
    [source.chapters],
  );
  const src = { ...source, kind: "mp4" as const };
  return (
    <WatchShell {...rest} chapters={chapters} video={(v) => <Mp4View source={src} {...v} />} />
  );
};

/** MP4 を <video> で再生する */
export const Mp4View: React.FC<ViewProps<Mp4Source>> = ({ source, start, w, seekRef, posRef }) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    seekRef.current = (t) => {
      const c = clampSeek(w.state.current, t);
      w.onJump(c.to);
      v.currentTime = c.to;
    };
    let resumed = false;
    // URL の差し替え中（refresh.ts）は、読み込み直しで起きる再生・停止・シークを記録しない
    let swapping = false;
    const stopRefresh = source.refresh
      ? keepSourceFresh(v, source.refresh, {
          swapping: (on) => {
            swapping = on;
          },
          swapped: (at) => w.onJump(at),
        })
      : null;
    const onMeta = () => {
      if (resumed || swapping) return;
      resumed = true;
      // 続きから（最後まで見ていたら先頭から）
      const at = start >= source.duration - 1 ? 0 : start;
      w.onJump(at);
      v.currentTime = at;
    };
    const onSeeking = () => {
      if (swapping) return;
      const c = clampSeek(w.state.current, v.currentTime);
      if (!c.allowed) {
        w.onTime(v.currentTime, false);
        v.currentTime = c.to;
      }
      w.onJump(Math.min(v.currentTime, c.to));
    };
    const onTime = () => {
      if (swapping) return;
      posRef.current = v.currentTime;
      if (v.seeking) return;
      const back = w.onTime(v.currentTime, !v.paused);
      if (back != null) v.currentTime = back;
    };
    const onRate = () => {
      if (v.playbackRate !== 1) v.playbackRate = 1;
    };
    const onPlay = () => !swapping && w.onPlay(v.currentTime);
    const onPause = () => !swapping && !v.ended && w.onPause(v.currentTime);
    const onEnded = () => !swapping && w.report("ended", v.currentTime);
    v.addEventListener("loadedmetadata", onMeta);
    v.addEventListener("seeking", onSeeking);
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("ratechange", onRate);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("ended", onEnded);
    if (v.readyState >= 1) onMeta();
    return () => {
      stopRefresh?.();
      v.removeEventListener("loadedmetadata", onMeta);
      v.removeEventListener("seeking", onSeeking);
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("ratechange", onRate);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("ended", onEnded);
    };
    // start は最初の1回だけ使う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.src]);
  return (
    <video
      ref={ref}
      src={source.src}
      poster={source.poster}
      controls
      playsInline
      preload="metadata"
      disablePictureInPicture
      controlsList="nodownload noplaybackrate noremoteplayback"
      onContextMenu={(e) => e.preventDefault()}
      style={{ width: "100%", aspectRatio: "16 / 9", background: "#000", display: "block" }}
    />
  );
};
