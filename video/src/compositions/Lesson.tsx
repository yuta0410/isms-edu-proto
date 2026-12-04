// 研修動画のコンポジション：表紙 → 目次 → スライドごとの場面 → まとめ → 確認テストへの案内 → クレジット
// public/lessons/<動画ID>/timeline.json だけを読む（pipeline/script.ts・narrate.ts が作る）
import { Audio } from "@remotion/media";
import {
  AbsoluteFill,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
  type CalculateMetadataFunction,
} from "remotion";
import { Captions } from "../captions/Captions.tsx";
import { FULL_BLEED, SLIDE_PARTS, type SceneTiming } from "../slides/Slides.tsx";
import { FONT, FRAME, THEME, alpha } from "../theme.ts";
import type { LessonScene, LessonTimeline, TimedScene } from "../types.ts";

export type LessonProps = {
  lessonId: string;
  timeline: LessonTimeline | null;
  /**
   * 音声ファイルの置き場所（URL の先頭。例：https://…/lessons/<動画ID>）。
   * 省略時は public/ から読む（書き出し・Studio）。本線の画面に組み込むときに、保存先の URL を渡す
   */
  assetBase?: string | null;
};

/** timeline の音声パス（lessons/<動画ID>/audio/x.wav）を、読み込む URL にする */
export const audioUrl = (path: string, assetBase?: string | null) =>
  assetBase
    ? `${assetBase.replace(/\/$/, "")}/${path.replace(/^lessons\/[^/]+\//, "")}`
    : staticFile(path);

export const calculateLessonMetadata: CalculateMetadataFunction<LessonProps> = async ({
  props,
  abortSignal,
}) => {
  const timeline =
    props.timeline ??
    ((await (
      await fetch(staticFile(`lessons/${props.lessonId}/timeline.json`), { signal: abortSignal })
    ).json()) as LessonTimeline);
  return {
    durationInFrames: Math.ceil(timeline.total_seconds * timeline.fps),
    fps: timeline.fps,
    width: timeline.width,
    height: timeline.height,
    props: { ...props, timeline },
  };
};

const sceneTiming = (
  sc: LessonScene,
  ts: TimedScene,
  fps: number,
  frames: number,
  credit: string | null,
): SceneTiming => {
  const n = Math.max(0, ...sc.segments.map((s) => (s.reveal ?? -1) + 1));
  const cues: (number | null)[] = Array.from({ length: n }, () => null);
  const active: ([number, number] | null)[] = Array.from({ length: n }, () => null);
  let emphasisAt: number | null = null;
  sc.segments.forEach((s, k) => {
    const t = ts.segments[k];
    if (!t) return;
    const a = Math.round(t.start * fps);
    const b = Math.round((t.start + t.duration) * fps);
    if (s.reveal != null) {
      cues[s.reveal] = a;
      active[s.reveal] = [a, b];
    }
    if (s.show_emphasis && emphasisAt == null) emphasisAt = a;
  });
  return { cues, active, emphasisAt, emphasis: sc.emphasis, durationInFrames: frames, credit };
};

/** 下の帯：教材名・チャプター・進み具合 */
const Footer: React.FC<{ title: string; chapter: string; total: number; offset: number }> = ({
  title,
  chapter,
  total,
  offset,
}) => {
  const frame = useCurrentFrame();
  const progress = Math.min(1, (frame + offset) / total);
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: FRAME.padX,
          right: FRAME.padX,
          bottom: 14,
          height: FRAME.footerH - 14,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontFamily: FONT,
          fontWeight: 400,
          fontSize: 22,
          color: THEME.muted,
        }}
      >
        <span>情報セキュリティ研修 ｜ {title}</span>
        <span>{chapter}</span>
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 6,
          background: THEME.surface,
        }}
      >
        <div style={{ height: "100%", width: `${progress * 100}%`, background: THEME.primary }} />
      </div>
    </>
  );
};

const Scene: React.FC<{
  sc: LessonScene;
  ts: TimedScene;
  timeline: LessonTimeline;
  frames: number;
  offset: number;
}> = ({ sc, ts, timeline, frames, offset }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames: total } = useVideoConfig();
  const Part = SLIDE_PARTS[sc.layout];
  if (!Part) throw new Error(`未登録のスライド部品: ${sc.layout}`);
  const timing = sceneTiming(sc, ts, fps, frames, timeline.voice?.credit ?? null);
  const fade = interpolate(frame, [0, 8, frames - 6, frames], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const chapter = timeline.script.chapters[sc.chapter];
  return (
    <AbsoluteFill style={{ background: THEME.bg }}>
      <AbsoluteFill style={{ opacity: fade }}>
        <Part props={sc.props} timing={timing} />
      </AbsoluteFill>
      {!FULL_BLEED.has(sc.layout) && (
        <Footer
          title={timeline.script.title}
          chapter={chapter?.title ?? ""}
          total={total}
          offset={offset}
        />
      )}
    </AbsoluteFill>
  );
};

export const Lesson: React.FC<LessonProps> = ({ timeline, assetBase }) => {
  const { fps } = useVideoConfig();
  if (!timeline) return null;
  return (
    <AbsoluteFill style={{ background: THEME.bg }}>
      {timeline.scenes.map((ts, i) => {
        const sc = timeline.script.scenes[i];
        const from = Math.round(ts.start * fps);
        const frames = Math.round((ts.start + ts.duration) * fps) - from;
        return (
          <Sequence key={ts.id} from={from} durationInFrames={frames} name={`${i}:${sc.id}`}>
            <Scene sc={sc} ts={ts} timeline={timeline} frames={frames} offset={from} />
            {ts.segments.map((s) =>
              s.audio ? (
                <Sequence key={s.id} from={Math.round(s.start * fps)} name={s.id} layout="none">
                  <Audio src={audioUrl(s.audio, assetBase)} />
                </Sequence>
              ) : null,
            )}
          </Sequence>
        );
      })}
      <Captions captions={timeline.captions} />
      {timeline.draft && (
        <div
          style={{
            position: "absolute",
            right: 24,
            top: 20,
            fontFamily: FONT,
            fontSize: 22,
            color: "#ffffff",
            background: alpha(THEME.rule, 0.9),
            padding: "4px 14px",
            borderRadius: 4,
          }}
        >
          仮の長さ（音声なし）
        </div>
      )}
    </AbsoluteFill>
  );
};
