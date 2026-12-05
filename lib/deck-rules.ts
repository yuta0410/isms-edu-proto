/**
 * 教材の構成と文字量のルール（T10）。AI のプロンプト・生成結果の確認（lib/ai/schema.ts）・
 * 生成画面の編集欄が同じ値を使う（ブラウザからも読むので server-only にしない）。
 */
import { type DeckLength, lengthSpec } from "@/lib/generate-options";
import type { QuizCategory, Slide, SlideSection } from "@/lib/types";

/** 構成の順番と、各部の枚数 */
export const SECTIONS: { key: SlideSection; label: string; min: number; max: number }[] = [
  { key: "intro", label: "導入", min: 1, max: 1 },
  { key: "incident", label: "インシデント事例", min: 1, max: 2 },
  { key: "risk", label: "リスク", min: 1, max: 2 },
  { key: "rule", label: "一般ルール（IPA 基準）", min: 2, max: 4 },
  { key: "company_rule", label: "自社のルール", min: 1, max: 2 },
  { key: "summary", label: "まとめ", min: 1, max: 1 },
];

export const SECTION_LABEL: Record<SlideSection, string> = Object.fromEntries(
  SECTIONS.map((s) => [s.key, s.label]),
) as Record<SlideSection, string>;

export const TEXT_LIMITS = {
  slides: { min: 8, max: 12 },
  titleChars: 30,
  bullets: { min: 1, max: 3 },
  bulletChars: 40,
  /** ナレーションの目安（プロンプトで指示）と、確認で許す範囲 */
  narration: { target: [150, 300] as const, min: 80, max: 450 },
};

/** 文字数（絵文字なども1文字と数える） */
export const charCount = (s: string) => [...s].length;

/** 1枚のスライドの文字量の問題（日本語。なければ空） */
export function slideTextProblems(s: Pick<Slide, "title" | "bullets" | "narration">): string[] {
  const L = TEXT_LIMITS;
  const p: string[] = [];
  if (charCount(s.title) > L.titleChars) p.push(`タイトルが ${L.titleChars} 字を超えています（${charCount(s.title)} 字）`);
  if (s.bullets.length < L.bullets.min || s.bullets.length > L.bullets.max) {
    p.push(`要点は ${L.bullets.min}〜${L.bullets.max} 個にしてください（${s.bullets.length} 個）`);
  }
  s.bullets.forEach((b, i) => {
    if (charCount(b) > L.bulletChars) p.push(`要点${i + 1}が ${L.bulletChars} 字を超えています（${charCount(b)} 字）`);
  });
  const n = charCount(s.narration);
  if (n < L.narration.min || n > L.narration.max) p.push(`ナレーションは ${L.narration.min}〜${L.narration.max} 字にしてください（${n} 字）`);
  return p;
}

/**
 * 「自社のルール」の部の扱い。required：追加指示がある（必ず作る）、optional：有効な社内規定のルールだけがある
 * （テーマに関係するルールがあれば作る）、none：どちらもない（作らない。自社のルールを作り出さない）
 */
export type CompanyRuleMode = "required" | "optional" | "none";

/**
 * 標準教材（全社共通）の一般ルールの部の上限。標準教材には「自社のルール」の部がないので、
 * その代わりに誰にでも当てはまる「実践のポイント」を一般ルールの部に足せるようにする
 */
export const STANDARD_RULE_MAX = 6;

/** 各部の枚数の範囲。length（教材の長さ）を指定したときはその長さの範囲、ないときは従来の範囲（SECTIONS） */
export function sectionRange(key: SlideSection, o: { standard?: boolean; length?: DeckLength } = {}): { min: number; max: number } {
  const base = o.length ? lengthSpec(o.length).sections[key] : SECTIONS.find((s) => s.key === key)!;
  // 標準教材は「自社のルール」の部の代わりに、実践のポイントを一般ルールの部に足せる
  const max = key === "rule" && o.standard ? (o.length ? base.max + 2 : STANDARD_RULE_MAX) : base.max;
  return { min: base.min, max };
}

/** 合計の枚数の範囲（length があればその長さ、なければ従来の 8〜12 枚） */
export const slideRange = (length?: DeckLength) => (length ? lengthSpec(length).slides : TEXT_LIMITS.slides);

/** 構成（部の順番と枚数）の問題。standard なら一般ルールの部を多めに許す。length は教材の長さ（生成の設定） */
export function structureProblems(sections: SlideSection[], mode: CompanyRuleMode, o: { standard?: boolean; length?: DeckLength } = {}): string[] {
  const p: string[] = [];
  const total = slideRange(o.length);
  if (sections.length < total.min || sections.length > total.max) {
    p.push(`スライドは ${total.min}〜${total.max} 枚にしてください（今は ${sections.length} 枚）`);
  }
  const order = SECTIONS.map((s) => s.key);
  for (let i = 1; i < sections.length; i++) {
    if (order.indexOf(sections[i]) < order.indexOf(sections[i - 1])) {
      p.push(`構成の順番が違います（${i + 1}枚目の「${SECTION_LABEL[sections[i]]}」が「${SECTION_LABEL[sections[i - 1]]}」の後にあります）。順番は ${SECTIONS.map((s) => s.label).join(" → ")}`);
      break;
    }
  }
  for (const s of SECTIONS) {
    const n = sections.filter((x) => x === s.key).length;
    if (s.key === "company_rule" && mode === "none") {
      if (n > 0) p.push("追加指示も社内規定もないので「自社のルール」のスライドは作らないでください（自社のルールを作り出さない）");
      continue;
    }
    if (s.key === "company_rule" && mode === "optional" && n === 0) continue;
    const { min, max } = sectionRange(s.key, o);
    if (n < min || n > max) p.push(`「${s.label}」は ${min === max ? min : `${min}〜${max}`} 枚にしてください（今は ${n} 枚）`);
  }
  return p;
}

/**
 * 受講の目安時間（分）。ナレーションを1分 300 字で読み上げる時間と、確認テスト1問 30 秒の合計を四捨五入する。
 * AI が書いた値は教材ごとにばらつくため、標準教材はこの計算値を使う。
 */
export const MINUTES_RULE = { narrationCharsPerMinute: 300, minutesPerQuestion: 0.5 };
export function estimateMinutes(deck: { slides: Pick<Slide, "narration">[]; quiz: unknown[] }): number {
  const chars = deck.slides.reduce((a, s) => a + charCount(s.narration ?? ""), 0);
  return Math.max(1, Math.round(chars / MINUTES_RULE.narrationCharsPerMinute + deck.quiz.length * MINUTES_RULE.minutesPerQuestion));
}

/**
 * 標準教材（全社共通）に使わない表現。特定の会社を前提にした言い方と、実際の出来事に見える事例の書き方
 */
export const STANDARD_FORBIDDEN_PHRASES = ["当社", "自社", "弊社", "わが社", "我が社", "管理者からの指示", "一般ルールより優先", "ある会社では", "ある会社で"];

/** 標準教材として使えない箇所（自社のルールの部・特定の会社を前提にした表現）。なければ空 */
export function standardDeckProblems(deck: {
  title?: string;
  description?: string;
  slides: Pick<Slide, "title" | "bullets" | "narration" | "section">[];
  quiz: { question: string; options: string[]; explanation?: string; option_explanations?: string[] }[];
}): string[] {
  const p: string[] = [];
  const check = (where: string, text: string | undefined) => {
    for (const w of STANDARD_FORBIDDEN_PHRASES) if (text?.includes(w)) p.push(`${where}に「${w}」があります（標準教材は全社共通なので使わない）`);
  };
  check("教材名", deck.title);
  check("教材の説明", deck.description);
  deck.slides.forEach((s, i) => {
    if (s.section === "company_rule") p.push(`スライド${i + 1}：標準教材に「自社のルール」の部は入れない（一般的な実践のポイントは一般ルールの部に入れる）`);
    check(`スライド${i + 1}のタイトル`, s.title);
    s.bullets.forEach((b, k) => check(`スライド${i + 1}の要点${k + 1}`, b));
    check(`スライド${i + 1}のナレーション`, s.narration);
  });
  deck.quiz.forEach((q, i) => {
    check(`問題${i + 1}の問題文`, q.question);
    q.options.forEach((o, k) => check(`問題${i + 1}の選択肢${k + 1}`, o));
    check(`問題${i + 1}の解説`, q.explanation);
    (q.option_explanations ?? []).forEach((o, k) => check(`問題${i + 1}の選択肢${k + 1}の解説`, o));
  });
  return p;
}

/** 確認テストの問題のカテゴリ（T11。弱点分析 T16 で使う。DB の quizzes_category_check と同じ） */
export const QUIZ_CATEGORIES: { key: QuizCategory; label: string }[] = [
  { key: "password", label: "パスワード・認証" },
  { key: "phishing", label: "メール・フィッシング" },
  { key: "removable_media", label: "持ち出し・記録媒体" },
  { key: "personal_info", label: "個人情報の取り扱い" },
  { key: "telework", label: "テレワーク・社外" },
  { key: "sns", label: "SNS・情報発信" },
  { key: "incident_report", label: "インシデント報告" },
  { key: "physical", label: "物理的セキュリティ" },
  { key: "malware", label: "マルウェア・ウイルス対策" },
  { key: "cloud", label: "クラウド・外部サービスの利用" },
];

export const QUIZ_CATEGORY_LABEL: Record<QuizCategory, string> = Object.fromEntries(
  QUIZ_CATEGORIES.map((c) => [c.key, c.label]),
) as Record<QuizCategory, string>;

export const QUIZ_LIMITS = {
  questions: { min: 5, max: 10 },
  options: { min: 3, max: 5 },
};

/** 合格基準（正答率 %）として選べる値。既定は 80 */
export const PASS_RATE_CHOICES = [60, 70, 80, 90, 100] as const;
export const DEFAULT_PASS_RATE = 80;

/** 合格基準の表現（画面・修了証で共通） */
export function passRateText(rate: number): string {
  return rate >= 100 ? "全問正解" : `正答率${rate}%以上`;
}

/** 社内規定のルールのカテゴリ（確認テストの10カテゴリ＋その他）。T13 */
export const POLICY_RULE_CATEGORY_LABELS: string[] = [...QUIZ_CATEGORIES.map((c) => c.label), "その他"];
