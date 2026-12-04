/**
 * 生成結果の形（JSON スキーマ）と、形式・分量の確認。
 * API の構造化出力でスキーマに沿った JSON を受け取り、件数などスキーマで表せない条件はここで確かめる。
 * 合わなければ理由を添えて再試行する（lib/ai/generate.ts）。
 */
import type { SlideDeck } from "@/lib/types";

export const DECK_LIMITS = {
  slides: { min: 4, max: 12 },
  bullets: { min: 1, max: 4 },
  quiz: { min: 3, max: 10 },
  options: { min: 3, max: 5 },
  titleChars: 60,
  bulletChars: 80,
};

export const DECK_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "description", "estimated_minutes", "slides", "quiz"],
  properties: {
    title: { type: "string", description: "教材のタイトル（30字以内）" },
    description: { type: "string", description: "教材の概要（80字以内）" },
    estimated_minutes: { type: "integer", description: "受講の目安時間（分）" },
    slides: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "bullets", "narration", "sources"],
        properties: {
          title: { type: "string" },
          bullets: { type: "array", items: { type: "string" } },
          narration: { type: "string", description: "講師の読み上げ原稿" },
          sources: { type: "array", items: { type: "string" }, description: "根拠にした公開資料の名称（なければ空）" },
        },
      },
    },
    quiz: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["question", "options", "answer_index", "explanation"],
        properties: {
          question: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          answer_index: { type: "integer", description: "正解の選択肢の番号（0始まり）" },
          explanation: { type: "string" },
        },
      },
    },
  },
} as const;

type Raw = {
  title?: unknown; description?: unknown; estimated_minutes?: unknown;
  slides?: { title?: unknown; bullets?: unknown; narration?: unknown; sources?: unknown }[];
  quiz?: { question?: unknown; options?: unknown; answer_index?: unknown; explanation?: unknown }[];
};

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(str);

/** 形式と分量を確かめる。問題があれば日本語の理由の一覧を返す（再試行のときモデルに伝える） */
export function validateDeck(raw: unknown, keyword: string): { ok: true; deck: SlideDeck } | { ok: false; problems: string[] } {
  const p: string[] = [];
  const r = (raw ?? {}) as Raw;
  const L = DECK_LIMITS;
  if (!str(r.title)) p.push("title が空です");
  if (!str(r.description)) p.push("description が空です");
  const minutes = Number.isInteger(r.estimated_minutes) ? (r.estimated_minutes as number) : NaN;
  if (!(minutes >= 1 && minutes <= 60)) p.push("estimated_minutes は 1〜60 の整数にしてください");
  const slides = Array.isArray(r.slides) ? r.slides : [];
  if (slides.length < L.slides.min || slides.length > L.slides.max) {
    p.push(`スライドは ${L.slides.min}〜${L.slides.max} 枚にしてください（今は ${slides.length} 枚）`);
  }
  slides.forEach((s, i) => {
    if (!str(s.title) || s.title.length > L.titleChars) p.push(`スライド${i + 1}：title は ${L.titleChars} 字以内で必須です`);
    if (!strs(s.bullets) || s.bullets.length < L.bullets.min || s.bullets.length > L.bullets.max) {
      p.push(`スライド${i + 1}：bullets は ${L.bullets.min}〜${L.bullets.max} 個にしてください`);
    } else if (s.bullets.some((b) => b.length > L.bulletChars)) {
      p.push(`スライド${i + 1}：bullets は1つ ${L.bulletChars} 字以内にしてください`);
    }
    if (!str(s.narration)) p.push(`スライド${i + 1}：narration が空です`);
    if (!Array.isArray(s.sources) || !s.sources.every((x) => typeof x === "string")) p.push(`スライド${i + 1}：sources は文字列の配列にしてください`);
  });
  const quiz = Array.isArray(r.quiz) ? r.quiz : [];
  if (quiz.length < L.quiz.min || quiz.length > L.quiz.max) p.push(`クイズは ${L.quiz.min}〜${L.quiz.max} 問にしてください（今は ${quiz.length} 問）`);
  quiz.forEach((q, i) => {
    if (!str(q.question)) p.push(`問${i + 1}：question が空です`);
    const n = strs(q.options) ? q.options.length : 0;
    if (n < L.options.min || n > L.options.max) p.push(`問${i + 1}：選択肢は ${L.options.min}〜${L.options.max} 個にしてください`);
    if (!Number.isInteger(q.answer_index) || (q.answer_index as number) < 0 || (q.answer_index as number) >= n) {
      p.push(`問${i + 1}：answer_index が選択肢の範囲外です`);
    }
    if (!str(q.explanation)) p.push(`問${i + 1}：explanation が空です`);
  });
  if (p.length > 0) return { ok: false, problems: p.slice(0, 20) };
  return {
    ok: true,
    deck: {
      keyword,
      title: (r.title as string).trim(),
      description: (r.description as string).trim(),
      estimated_minutes: minutes,
      slides: slides.map((s) => ({
        title: (s.title as string).trim(),
        bullets: (s.bullets as string[]).map((b) => b.trim()),
        narration: (s.narration as string).trim(),
        sources: (s.sources as string[]).map((x) => x.trim()).filter(Boolean),
      })),
      quiz: quiz.map((q) => ({
        question: (q.question as string).trim(),
        options: (q.options as string[]).map((o) => o.trim()),
        answer_index: q.answer_index as number,
        explanation: (q.explanation as string).trim(),
      })),
    },
  };
}
