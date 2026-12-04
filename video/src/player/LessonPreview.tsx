// V06：管理画面の動画プレビュー。教材データ（lib/types.ts の Course）を渡すと、書き出さずにその場で動画として再生する
// - 音声は作らない（ナレーションの長さは文字数からの見積もり。字幕と画面の動きは見積もりの時刻で出る）
// - course が変わるたびに作り直すので、スライドやナレーションを直すとすぐ反映される
// - 早送りの制限はない（確認用）
"use client";

import { Player, type PlayerRef } from "@remotion/player";
import { useMemo, useRef, type CSSProperties } from "react";
import type { LayoutOverrides } from "../script/buildScript.ts";
import { Lesson, type LessonProps } from "../compositions/Lesson.tsx";
import {
  buildPreviewTimeline,
  durationInFrames,
  type CourseInput,
  type PolicyInput,
} from "./lessonData.ts";

export type LessonPreviewProps = {
  course: CourseInput;
  policy?: PolicyInput | null;
  overrides?: LayoutOverrides;
  /** 外側の箱の見た目（幅は親に合わせ、高さは 16:9 で決まる） */
  style?: CSSProperties;
  className?: string;
  /** チャプター一覧を出す（クリックでその位置へ移動） */
  showChapters?: boolean;
};

const fmt = (sec: number) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

export const LessonPreview: React.FC<LessonPreviewProps> = ({
  course,
  policy,
  overrides,
  style,
  className,
  showChapters = true,
}) => {
  const ref = useRef<PlayerRef>(null);
  const timeline = useMemo(
    () => buildPreviewTimeline({ course, policy, overrides }),
    [course, policy, overrides],
  );
  const inputProps = useMemo<LessonProps>(
    () => ({ lessonId: course.id, timeline, assetBase: null }),
    [course.id, timeline],
  );
  return (
    <div className={className} style={style}>
      <Player
        ref={ref}
        component={Lesson}
        inputProps={inputProps}
        durationInFrames={durationInFrames(timeline)}
        fps={timeline.fps}
        compositionWidth={timeline.width}
        compositionHeight={timeline.height}
        style={{ width: "100%", aspectRatio: "16 / 9" }}
        controls
        allowFullscreen
        clickToPlay
        acknowledgeRemotionLicense
      />
      {showChapters && (
        <ol style={{ listStyle: "none", margin: "8px 0 0", padding: 0, fontSize: 13 }}>
          {timeline.chapters.map((c) => (
            <li key={c.index}>
              <button
                type="button"
                onClick={() => ref.current?.seekTo(Math.round(c.start * timeline.fps))}
                style={{
                  all: "unset",
                  cursor: "pointer",
                  display: "flex",
                  gap: 8,
                  padding: "4px 0",
                }}
              >
                <span style={{ fontVariantNumeric: "tabular-nums", opacity: 0.6 }}>
                  {fmt(c.start)}
                </span>
                <span>{c.title}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <p style={{ margin: "4px 0 0", fontSize: 12, opacity: 0.6 }}>
        プレビューは音声なし・仮の長さ（約{fmt(timeline.total_seconds)}
        ）です。実際の長さはナレーションを作ると決まります。
      </p>
    </div>
  );
};
