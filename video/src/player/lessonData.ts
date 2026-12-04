// 本線の画面から使う、教材データ → 動画のタイムラインの変換
// - プレビュー（V06）：音声を作らずに、文字数から見積もった仮の長さで組み立てる（その場で計算するので、直すとすぐ反映される）
// - 受講（V07）：書き出しのときに作った timeline.json（音声つき）をそのまま使う
import format from "../../formats/training.json";
import voice from "../../data/voice.json";
import {
  buildLessonScript,
  type FormatConfig,
  type LayoutOverrides,
} from "../script/buildScript.ts";
import { buildTimeline } from "../script/timeline.ts";
import type { LessonTimeline, SourceCourse, SourcePolicy } from "../types.ts";

export const FORMAT = format as FormatConfig;

/**
 * 本線の lib/types.ts の Course をそのまま渡せる形（動画で使う項目だけ）
 * quiz の answer_index などの余分な項目はあっても構わない
 */
export type CourseInput = SourceCourse;
export type PolicyInput = SourcePolicy;

/** 教材データから、音声なし（仮の長さ）のタイムラインを作る */
export const buildPreviewTimeline = (opts: {
  course: CourseInput;
  /** 反映する社内規定（「当社ルール」の強調）。なければ一般の教材 */
  policy?: PolicyInput | null;
  /** スライドごとの見せ方の上書き。本線の Slide に layout・visual があれば不要 */
  overrides?: LayoutOverrides;
}): LessonTimeline => {
  const script = buildLessonScript({
    course: opts.course,
    policy: opts.policy ?? null,
    format: FORMAT,
    overrides: opts.overrides ?? {},
  });
  return buildTimeline({
    script,
    format: FORMAT,
    voice: {
      provider: voice.provider,
      name: voice.speaker_name,
      style: voice.style_name,
      credit: voice.credit,
    },
  });
};

/** タイムラインの長さ（コマ数） */
export const durationInFrames = (t: LessonTimeline) =>
  Math.max(1, Math.ceil(t.total_seconds * t.fps));
