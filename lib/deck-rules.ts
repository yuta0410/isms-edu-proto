/**
 * 教材の構成と文字量のルール（T10）。AI のプロンプト・生成結果の確認（lib/ai/schema.ts）・
 * 生成画面の編集欄が同じ値を使う（ブラウザからも読むので server-only にしない）。
 */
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

/** 構成（部の順番と枚数）の問題 */
export function structureProblems(sections: SlideSection[], mode: CompanyRuleMode): string[] {
  const p: string[] = [];
  const L = TEXT_LIMITS;
  if (sections.length < L.slides.min || sections.length > L.slides.max) {
    p.push(`スライドは ${L.slides.min}〜${L.slides.max} 枚にしてください（今は ${sections.length} 枚）`);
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
    if (n < s.min || n > s.max) p.push(`「${s.label}」は ${s.min === s.max ? s.min : `${s.min}〜${s.max}`} 枚にしてください（今は ${n} 枚）`);
  }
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
