/**
 * 「教材をつくる」の設定（長さ・確認テストの問題数・対象）と、生成前に出す見込み（API の料金・動画の書き出し時間）。
 * 画面・生成 API・AI への指示・出力の形・確認で同じ値を使う（ブラウザからも読むので server-only にしない）。
 */
import type { SlideSection } from "@/lib/types";

export type DeckLength = "short" | "standard" | "long";
export type Audience = "all" | "new_hire" | "manager";

export interface GenerateOptions {
  length: DeckLength;
  quizCount: number;
  audience: Audience;
}

/** 各部の枚数（長さごと）。company_rule は自社のルールがあるときだけ（なければ 0 枚） */
export type SectionRange = Record<SlideSection, { min: number; max: number }>;

export const LENGTH_OPTIONS: {
  value: DeckLength;
  label: string;
  slides: { min: number; max: number };
  sections: SectionRange;
}[] = [
  {
    value: "short",
    label: "短め",
    slides: { min: 5, max: 6 },
    sections: {
      intro: { min: 1, max: 1 },
      incident: { min: 1, max: 1 },
      risk: { min: 1, max: 1 },
      rule: { min: 1, max: 3 },
      company_rule: { min: 1, max: 1 },
      summary: { min: 1, max: 1 },
    },
  },
  {
    value: "standard",
    label: "標準",
    slides: { min: 10, max: 12 },
    sections: {
      intro: { min: 1, max: 1 },
      incident: { min: 1, max: 2 },
      risk: { min: 1, max: 2 },
      rule: { min: 3, max: 7 },
      company_rule: { min: 1, max: 2 },
      summary: { min: 1, max: 1 },
    },
  },
  {
    value: "long",
    label: "長め",
    slides: { min: 15, max: 18 },
    sections: {
      intro: { min: 1, max: 1 },
      incident: { min: 2, max: 3 },
      risk: { min: 2, max: 3 },
      rule: { min: 6, max: 10 },
      company_rule: { min: 1, max: 3 },
      summary: { min: 1, max: 1 },
    },
  },
];

export const QUIZ_COUNT_CHOICES = [5, 8, 10] as const;

export const AUDIENCE_OPTIONS: { value: Audience; label: string; prompt: string }[] = [
  {
    value: "all",
    label: "全社員向け",
    prompt: "受講するのは、職種・役職を問わない全社員です。専門用語は短い説明を添え、誰の業務にも当てはまる場面を例にしてください。",
  },
  {
    value: "new_hire",
    label: "新入社員向け",
    prompt:
      "受講するのは新入社員です。情報セキュリティの前提知識がない人に向けて、用語は必ずかみ砕いて説明し、入社直後に出会う場面（初めてのアカウント・メール・社外への持ち出し・困ったときの相談先など）を例にしてください。確認テストも基本の行動を確かめる問題を中心にしてください。",
  },
  {
    value: "manager",
    label: "管理職向け",
    prompt:
      "受講するのは管理職です。自分が守ることに加えて、部下への指導・インシデントが起きたときの判断と報告・権限やアクセスの管理など、管理職の役割と責任の場面を例にしてください。確認テストも管理職として判断する場面の問題を中心にしてください。",
  },
];

export const DEFAULT_GENERATE_OPTIONS: GenerateOptions = { length: "standard", quizCount: 8, audience: "all" };

/** 予備の問題の数。本編の問題が形式に合わないときに入れ替える（作り直さずに問題数を合わせるため） */
export const SPARE_QUIZ = 2;

export function lengthSpec(length: DeckLength) {
  return LENGTH_OPTIONS.find((o) => o.value === length) ?? LENGTH_OPTIONS[1];
}

export const lengthLabel = (o: Pick<GenerateOptions, "length">) => {
  const s = lengthSpec(o.length);
  return `${s.label}（${s.slides.min}〜${s.slides.max}枚）`;
};

export const audienceSpec = (a: Audience) => AUDIENCE_OPTIONS.find((o) => o.value === a) ?? AUDIENCE_OPTIONS[0];

/** 送られてきた設定を読む。省いた項目は既定値。決まった値でなければ null */
export function parseGenerateOptions(raw: unknown): GenerateOptions | null {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const length = o.length ?? DEFAULT_GENERATE_OPTIONS.length;
  const quizCount = o.quizCount ?? DEFAULT_GENERATE_OPTIONS.quizCount;
  const audience = o.audience ?? DEFAULT_GENERATE_OPTIONS.audience;
  if (!LENGTH_OPTIONS.some((x) => x.value === length)) return null;
  if (!(QUIZ_COUNT_CHOICES as readonly unknown[]).includes(quizCount)) return null;
  if (!AUDIENCE_OPTIONS.some((x) => x.value === audience)) return null;
  return { length: length as DeckLength, quizCount: quizCount as number, audience: audience as Audience };
}

// ---------------------------------------------------------------- 見込み

/**
 * 見込みの元にする数（目安）。
 * - トークン：1枚（タイトル・要点・ナレーション 150〜300 字・出典の項目）約 550、1問（問題・選択肢4つ・解説・選択肢ごとの解説）約 600、
 *   教材の題名などの残り約 600。入力は固定の指示（キャッシュ）約 4,000 ＋ 依頼の文 約 800。考える分の出力として 1 回 約 3,000 を足す（2026-12-06 の開発環境の実測：標準・8問で出力 15,657・$0.34）
 * - 動画・書き出し：本番の実績（2026-12-06。10枚の教材が 11 分の動画になり、書き出し用のサーバー 8 vCPU で 1,715 秒＝28.6 分）から、
 *   動画は 1枚 約 1 分＋はじめに・まとめで 約 1 分、書き出しは動画1分あたり 約 2.6 分
 */
export const ESTIMATE_RULE = {
  tokensPerSlide: 550,
  tokensPerQuestion: 600,
  outputBase: 600,
  thinkingTokens: 3000,
  systemTokens: 4000,
  promptTokens: 800,
  videoMinutesPerSlide: 1.0,
  videoExtraMinutes: 1.0,
  renderMinutesPerVideoMinute: 2.6,
};

export interface EstimateBasis {
  /** 米ドル／100万トークン（単価のないモデルは null） */
  price: { input: number; output: number; cacheRead: number; cacheWrite5m: number } | null;
  usdJpy: number;
  renderUsdPerHour: number;
}

export interface GenerateEstimate {
  slides: { min: number; max: number };
  quiz: number;
  /** API の料金（1回の生成。作り直しがない場合） */
  apiUsd: { min: number; max: number } | null;
  apiJpy: { min: number; max: number } | null;
  videoMinutes: { min: number; max: number };
  renderMinutes: { min: number; max: number };
  renderUsd: { min: number; max: number };
}

function apiCost(slides: number, quiz: number, b: EstimateBasis): number | null {
  if (!b.price) return null;
  const R = ESTIMATE_RULE;
  const out = R.outputBase + R.thinkingTokens + slides * R.tokensPerSlide + (quiz + SPARE_QUIZ) * R.tokensPerQuestion;
  // 固定の指示は5分のキャッシュ。初回の書き込みとして見込む（多めに出る側）
  const usd = (R.systemTokens * b.price.cacheWrite5m + R.promptTokens * b.price.input + out * b.price.output) / 1_000_000;
  return usd;
}

const videoMin = (slides: number) => slides * ESTIMATE_RULE.videoMinutesPerSlide + ESTIMATE_RULE.videoExtraMinutes;

export function estimateGeneration(o: GenerateOptions, b: EstimateBasis): GenerateEstimate {
  const s = lengthSpec(o.length).slides;
  const lo = apiCost(s.min, o.quizCount, b);
  const hi = apiCost(s.max, o.quizCount, b);
  const v = { min: videoMin(s.min), max: videoMin(s.max) };
  const r = { min: v.min * ESTIMATE_RULE.renderMinutesPerVideoMinute, max: v.max * ESTIMATE_RULE.renderMinutesPerVideoMinute };
  return {
    slides: s,
    quiz: o.quizCount,
    apiUsd: lo === null || hi === null ? null : { min: lo, max: hi },
    apiJpy: lo === null || hi === null ? null : { min: lo * b.usdJpy, max: hi * b.usdJpy },
    videoMinutes: v,
    renderMinutes: r,
    renderUsd: { min: (r.min / 60) * b.renderUsdPerHour, max: (r.max / 60) * b.renderUsdPerHour },
  };
}

/** 「約 40〜48 円」のような範囲の表し方 */
export function rangeText(r: { min: number; max: number }, unit: string, digits = 0): string {
  const f = (n: number) => n.toFixed(digits);
  return f(r.min) === f(r.max) ? `約 ${f(r.min)} ${unit}` : `約 ${f(r.min)}〜${f(r.max)} ${unit}`;
}
