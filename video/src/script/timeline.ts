// 動画台本＋区切りごとの音声の長さ → タイムライン（場面の開始・長さ、字幕、チャプター）
// 音声がまだないときは、文字数からの見積もりで仮のタイムラインを作る（Studio で見た目を確かめるため）
import type {
  Caption,
  LessonScript,
  LessonTimeline,
  TimedChapter,
  TimedScene,
  VoiceInfo,
} from "../types.ts";
import { estimateSegmentSeconds, type FormatConfig } from "./buildScript.ts";

const round = (n: number) => Math.round(n * 1000) / 1000;

/** 字幕1枚の最大文字数（2行）と、1行の目安 */
export const CAPTION_MAX = 44;
export const CAPTION_LINE = 26;

/** 【】で囲んだ語を強調語として取り出し、表示からは括弧を外す */
const extractEmphasis = (text: string) => {
  const emphasis = [...text.matchAll(/【([^】]+)】/g)].map((m) => m[1]);
  return { text: text.replace(/[【】]/g, ""), emphasis };
};

/** 字幕を1枚に収まる長さに分ける（句読点で区切り、長すぎる句は途中で切る） */
export const splitCaption = (text: string): string[] => {
  const pieces = text.split(/(?<=[、。！？：])/).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const p of pieces) {
    if ((cur + p).length <= CAPTION_MAX) {
      cur += p;
      continue;
    }
    if (cur) out.push(cur);
    cur = p;
    while (cur.length > CAPTION_MAX) {
      out.push(cur.slice(0, CAPTION_MAX));
      cur = cur.slice(CAPTION_MAX);
    }
  }
  if (cur) out.push(cur);
  return out;
};

/** 1行が長いときは、真ん中に近い句読点（なければ真ん中）で改行する */
export const wrapCaption = (text: string): string => {
  if (text.length <= CAPTION_LINE) return text;
  const mid = text.length / 2;
  let best = -1;
  for (let i = 1; i < text.length - 1; i++) {
    if ("、。・：）」".includes(text[i]) && Math.abs(i + 1 - mid) < Math.abs(best + 1 - mid))
      best = i;
  }
  const at = best >= 0 && Math.abs(best + 1 - mid) < text.length * 0.3 ? best + 1 : Math.ceil(mid);
  return `${text.slice(0, at)}\n${text.slice(at)}`;
};

const weight = (s: string) => Math.max(1, s.replace(/[、。！？：「」（）\s]/g, "").length);

export const buildTimeline = (opts: {
  script: LessonScript;
  format: FormatConfig;
  /** 区切りの id → 音声の長さ（秒）と音声ファイル。ないときは見積もる */
  audio?: Record<string, { duration: number; file: string }>;
  voice?: VoiceInfo | null;
}): LessonTimeline => {
  const { script, format } = opts;
  const draft = !opts.audio;
  const scenes: TimedScene[] = [];
  const captions: Caption[] = [];
  let t = 0;
  script.scenes.forEach((sc, si) => {
    if (sc.silent_seconds != null || sc.segments.length === 0) {
      const d = sc.silent_seconds ?? 2;
      scenes.push({ id: sc.id, start: round(t), duration: d, segments: [] });
      t += d;
      return;
    }
    let local = format.scene_lead_seconds;
    const segments = sc.segments.map((s, k) => {
      const a = opts.audio?.[s.id];
      const duration = a?.duration ?? estimateSegmentSeconds(s.speech, format);
      const start = local;
      local += duration + (k < sc.segments.length - 1 ? format.segment_gap_seconds : 0);
      // 字幕：区切りの長さを、文字数の割合で分ける
      const { text, emphasis } = extractEmphasis(s.text);
      const parts = splitCaption(text);
      const total = parts.reduce((a2, p) => a2 + weight(p), 0);
      let c = t + start;
      for (const p of parts) {
        const d = (duration * weight(p)) / total;
        captions.push({
          scene: si,
          text: wrapCaption(p),
          start: round(c),
          end: round(c + d),
          emphasis: emphasis.filter((e) => p.includes(e)),
        });
        c += d;
      }
      return { id: s.id, audio: a?.file ?? null, start: round(start), duration: round(duration) };
    });
    const duration = round(local + format.scene_tail_seconds);
    scenes.push({ id: sc.id, start: round(t), duration, segments });
    t += duration;
  });

  const chapters: TimedChapter[] = script.chapters.map((ch) => {
    const own = scenes.filter((_, i) => script.scenes[i].chapter === ch.index);
    const start = own[0]?.start ?? 0;
    const last = own.at(-1);
    return { ...ch, start, end: last ? round(last.start + last.duration) : start };
  });

  return {
    version: 1,
    draft,
    fps: format.fps,
    width: format.width,
    height: format.height,
    total_seconds: round(t),
    script,
    scenes,
    captions,
    chapters,
    voice: opts.voice ?? null,
  };
};
