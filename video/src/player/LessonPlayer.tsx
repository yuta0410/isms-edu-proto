// V07：受講画面の動画再生（2通りに対応）。早送りの禁止・チャプター単位の視聴済み判定・視聴ログのイベントを出す
// - source.kind = "mp4"   ：書き出した MP4 を <video> で再生する（おすすめ。MP4 だけなら Mp4Player.tsx の LessonMp4Player の方が軽い）
// - source.kind = "player"：@remotion/player でその場で描いて再生する（timeline.json と音声ファイルを使う）
// 記録の保存はしない。onEvent で親の画面に知らせるので、親が learning_events に保存する（docs/integration-guide.md）
"use client";

import { Player, type PlayerRef } from "@remotion/player";
import { useEffect, useMemo, useRef } from "react";
import { Lesson, type LessonProps } from "../compositions/Lesson.tsx";
import type { LessonTimeline } from "../types.ts";
import { durationInFrames } from "./lessonData.ts";
import { Mp4View, type Mp4Source } from "./Mp4Player.tsx";
import { WatchShell, type ViewProps, type WatchProps } from "./tracker.tsx";
import { clampSeek, type WatchChapter } from "./watch.ts";

export type PlayerSource = {
  kind: "player";
  /** 書き出しに使った timeline.json（音声つき。draft: false のもの） */
  timeline: LessonTimeline;
  /** 音声ファイルの置き場所（例：https://…/lessons/<動画ID>）。timeline の audio/<区切り>.wav をこの下から読む */
  assetBase: string;
};

export type LessonSource = Mp4Source | PlayerSource;

export type LessonPlayerProps = WatchProps & { source: LessonSource };

export const LessonPlayer: React.FC<LessonPlayerProps> = ({ source, ...rest }) => {
  const chapters = useMemo<WatchChapter[]>(
    () =>
      (source.kind === "mp4" ? source.chapters : source.timeline.chapters).map((c) => ({
        index: c.index,
        title: c.title,
        start: c.start,
        end: c.end,
      })),
    [source],
  );
  return (
    <WatchShell
      {...rest}
      chapters={chapters}
      video={(v) =>
        source.kind === "mp4" ? (
          <Mp4View source={source} {...v} />
        ) : (
          <PlayerView source={source} {...v} />
        )
      }
    />
  );
};

/** @remotion/player でその場で描いて再生する */
const PlayerView: React.FC<ViewProps<PlayerSource>> = ({ source, start, w, seekRef, posRef }) => {
  const ref = useRef<PlayerRef>(null);
  const { timeline, assetBase } = source;
  const fps = timeline.fps;
  const inputProps = useMemo<LessonProps>(
    () => ({ lessonId: timeline.script.course_id, timeline, assetBase }),
    [timeline, assetBase],
  );
  const initialFrame = useMemo(
    () => (start >= timeline.total_seconds - 1 ? 0 : Math.floor(start * fps)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    const p = ref.current;
    if (!p) return;
    w.onJump(initialFrame / fps);
    seekRef.current = (t) => {
      const c = clampSeek(w.state.current, t);
      w.onJump(c.to);
      p.seekTo(Math.floor(c.to * fps));
    };
    const onFrame = ({ detail }: { detail: { frame: number } }) => {
      const t = detail.frame / fps;
      posRef.current = t;
      const back = w.onTime(t, p.isPlaying());
      if (back != null) p.seekTo(Math.floor(back * fps));
    };
    const onSeeked = ({ detail }: { detail: { frame: number } }) => {
      const t = detail.frame / fps;
      const c = clampSeek(w.state.current, t);
      if (!c.allowed) {
        w.onTime(t, false);
        p.seekTo(Math.floor(c.to * fps));
      }
      w.onJump(Math.min(t, c.to));
    };
    const onPlay = () => w.onPlay(p.getCurrentFrame() / fps);
    const onPause = () => w.onPause(p.getCurrentFrame() / fps);
    const onEnded = () => w.report("ended", p.getCurrentFrame() / fps);
    p.addEventListener("seeked", onSeeked);
    p.addEventListener("frameupdate", onFrame);
    p.addEventListener("play", onPlay);
    p.addEventListener("pause", onPause);
    p.addEventListener("ended", onEnded);
    return () => {
      p.removeEventListener("seeked", onSeeked);
      p.removeEventListener("frameupdate", onFrame);
      p.removeEventListener("play", onPlay);
      p.removeEventListener("pause", onPause);
      p.removeEventListener("ended", onEnded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, fps]);
  return (
    <Player
      ref={ref}
      component={Lesson}
      inputProps={inputProps}
      durationInFrames={durationInFrames(timeline)}
      fps={fps}
      compositionWidth={timeline.width}
      compositionHeight={timeline.height}
      initialFrame={initialFrame}
      style={{ width: "100%", aspectRatio: "16 / 9" }}
      controls
      allowFullscreen
      clickToPlay
      // 再生速度は変えさせない（速度の切り替えボタンを出さない。playbackRate は既定の 1）
      showPlaybackRateControl={false}
      moveToBeginningWhenEnded={false}
      acknowledgeRemotionLicense
    />
  );
};
