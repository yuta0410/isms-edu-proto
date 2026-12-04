/**
 * 生成結果の形（JSON スキーマ）と、形式・分量の確認。
 * API の構造化出力でスキーマに沿った JSON を受け取り、件数などスキーマで表せない条件はここで確かめる。
 * 合わなければ理由を添えて再試行する（lib/ai/generate.ts）。
 */
import { charCount, type CompanyRuleMode, QUIZ_CATEGORIES, QUIZ_LIMITS, SECTIONS, slideTextProblems, standardDeckProblems, structureProblems } from "@/lib/deck-rules";
import { INSTRUCTION_SOURCE, PUBLIC_SOURCE_KEYS, publicSource } from "@/lib/sources";
import type { QuizCategory, SlideDeck, SlideLayout, SlideSection, SlideSource } from "@/lib/types";

const LAYOUTS: SlideLayout[] = ["bullets", "flow", "compare"];

export const DECK_LIMITS = { quiz: QUIZ_LIMITS.questions, options: QUIZ_LIMITS.options };

export const SLIDE_ITEM_SCHEMA = {
        type: "object",
        additionalProperties: false,
        required: ["section", "layout", "title", "bullets", "emphasis", "narration", "public_sources", "from_instruction", "policy_rules"],
        properties: {
          section: { type: "string", enum: SECTIONS.map((x) => x.key), description: "構成の中での役割" },
          layout: { type: "string", enum: LAYOUTS, description: "見せ方：bullets 箇条書き / flow 手順 / compare 対比（「〜しない：〜する」の形）" },
          title: { type: "string" },
          emphasis: { type: "array", items: { type: "string" }, description: "要点の中で強調する語（要点の文字列にそのまま含まれる語。0〜3個）" },
          bullets: { type: "array", items: { type: "string" } },
          narration: { type: "string", description: "講師の読み上げ原稿" },
          public_sources: {
            type: "array",
            items: { type: "string", enum: PUBLIC_SOURCE_KEYS },
            description: "このスライドの根拠にした公開資料（決まった一覧から。なければ空）",
          },
          from_instruction: { type: "boolean", description: "管理者の追加指示（自社のルール）から作った内容か" },
          policy_rules: {
            type: "array",
            items: { type: "string" },
            description: "このスライドに反映した社内規定のルールの番号（<company_policy> の P1 など。なければ空）",
          },
        },
} as const;

export const QUIZ_ITEM_SCHEMA = {
        type: "object",
        additionalProperties: false,
        required: ["category", "question", "options", "answer_index", "explanation", "option_explanations"],
        properties: {
          category: { type: "string", enum: QUIZ_CATEGORIES.map((c) => c.key), description: "問題のカテゴリ" },
          question: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          answer_index: { type: "integer", description: "正解の選択肢の番号（0始まり）" },
          explanation: { type: "string", description: "問題全体の解説（正解の理由）" },
          option_explanations: { type: "array", items: { type: "string" }, description: "選択肢ごとの解説（options と同じ順番・同じ数）" },
        },
} as const;

export const DECK_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "description", "estimated_minutes", "slides", "quiz"],
  properties: {
    title: { type: "string", description: "教材のタイトル（30字以内）" },
    description: { type: "string", description: "教材の概要（80字以内）" },
    estimated_minutes: { type: "integer", description: "受講の目安時間（分）" },
    slides: { type: "array", items: SLIDE_ITEM_SCHEMA },
    quiz: { type: "array", items: QUIZ_ITEM_SCHEMA },
  },
} as const;

/** 標準教材への差し込み（T14）：自社のルールのスライドと追加の問題だけ */
export const ADDITION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["slides", "quiz"],
  properties: {
    slides: { type: "array", items: SLIDE_ITEM_SCHEMA },
    quiz: { type: "array", items: QUIZ_ITEM_SCHEMA },
  },
} as const;

type Raw = {
  title?: unknown; description?: unknown; estimated_minutes?: unknown;
  slides?: { section?: unknown; layout?: unknown; title?: unknown; bullets?: unknown; emphasis?: unknown; narration?: unknown; public_sources?: unknown; from_instruction?: unknown; policy_rules?: unknown }[];
  quiz?: { category?: unknown; question?: unknown; options?: unknown; answer_index?: unknown; explanation?: unknown; option_explanations?: unknown }[];
};

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(str);
const txt = (v: unknown): string => (typeof v === "string" ? v : "");

/** 形式と分量を確かめる。問題があれば日本語の理由の一覧を返す（再試行のときモデルに伝える） */
/** 生成に使った社内規定のルール（P1, P2 … の番号で AI に渡す） */
export interface DeckPolicyRule {
  ref: string;
  id: string;
  policyId: string;
  policyTitle: string;
  articleRef: string;
}

export function validateDeck(
  raw: unknown,
  keyword: string,
  opts: { hasInstruction: boolean; policyRules: DeckPolicyRule[]; standard?: boolean },
): { ok: true; deck: SlideDeck } | { ok: false; problems: string[] } {
  const mode: CompanyRuleMode = opts.standard ? "none" : opts.hasInstruction ? "required" : opts.policyRules.length > 0 ? "optional" : "none";
  const refs = new Map(opts.policyRules.map((x) => [x.ref, x]));
  const p: string[] = [];
  const r = (raw ?? {}) as Raw;
  const L = DECK_LIMITS;
  if (!str(r.title)) p.push("title が空です");
  if (!str(r.description)) p.push("description が空です");
  const minutes = Number.isInteger(r.estimated_minutes) ? (r.estimated_minutes as number) : NaN;
  if (!(minutes >= 1 && minutes <= 60)) p.push("estimated_minutes は 1〜60 の整数にしてください");
  const slides = Array.isArray(r.slides) ? r.slides : [];
  const keys = SECTIONS.map((x) => x.key) as string[];
  if (slides.every((x) => typeof x.section === "string" && keys.includes(x.section))) {
    p.push(...structureProblems(slides.map((x) => x.section as SlideSection), mode, { standard: opts.standard }));
  } else {
    p.push("各スライドの section を指定してください");
  }
  slides.forEach((s, i) => p.push(...slideProblems(s, i, opts, refs)));
  const quiz = Array.isArray(r.quiz) ? r.quiz : [];
  if (quiz.length < L.quiz.min || quiz.length > L.quiz.max) p.push(`クイズは ${L.quiz.min}〜${L.quiz.max} 問にしてください（今は ${quiz.length} 問）`);
  quiz.forEach((q, i) => p.push(...quizProblems(q, i)));
  // 正解の位置が偏りすぎない（全問同じ位置は不可）
  const pos = new Set(quiz.map((q) => q.answer_index));
  if (quiz.length >= 4 && pos.size === 1) p.push("正解の位置（answer_index）がすべて同じです。問題ごとにばらつかせてください");
  if (opts.standard && p.length === 0) {
    p.push(
      ...standardDeckProblems({
        title: txt(r.title),
        description: txt(r.description),
        slides: slides.map((s) => ({ title: txt(s.title), bullets: Array.isArray(s.bullets) ? s.bullets.map((x) => txt(x)) : [], narration: txt(s.narration), section: s.section as SlideSection })),
        quiz: quiz.map((q) => ({
          question: txt(q.question),
          options: Array.isArray(q.options) ? q.options.map((x) => txt(x)) : [],
          explanation: txt(q.explanation),
          option_explanations: Array.isArray(q.option_explanations) ? q.option_explanations.map((x) => txt(x)) : [],
        })),
      }),
    );
  }
  if (p.length > 0) return { ok: false, problems: p.slice(0, 20) };
  return {
    ok: true,
    deck: {
      keyword,
      title: (r.title as string).trim(),
      description: (r.description as string).trim(),
      estimated_minutes: minutes,
      slides: slides.map((s) => toSlide(s, refs)),
      quiz: quiz.map(toQuiz),
    },
  };
}

type RawSlide = NonNullable<Raw["slides"]>[number];
type RawQuiz = NonNullable<Raw["quiz"]>[number];

/** 確認済みの1枚を教材のスライドにする（出典：社内規定 → 追加指示 → 公開資料の順） */
function toSlide(s: RawSlide, refs: Map<string, DeckPolicyRule>): SlideDeck["slides"][number] {
        const bullets = (s.bullets as string[]).map((b) => b.trim());
        // 強調語は、要点に実際に含まれるものだけ残す
        const emphasis = (Array.isArray(s.emphasis) ? s.emphasis : [])
          .filter((w): w is string => typeof w === "string" && charCount(w.trim()) >= 2)
          .map((w) => w.trim())
          .filter((w) => bullets.some((b) => b.includes(w)))
          .slice(0, 3);
        return {
        section: s.section as SlideSection,
        layout: LAYOUTS.includes(s.layout as SlideLayout) ? (s.layout as SlideLayout) : "bullets",
        title: (s.title as string).trim(),
        bullets,
        ...(emphasis.length > 0 ? { emphasis } : {}),
        narration: (s.narration as string).trim(),
        sources: [
          // 同じ条文（規定名と条番号が同じ）から複数のルールを使ったときは、出典を1つにまとめる
          ...[...new Map(
            [...new Set(s.policy_rules as string[])].map((ref): [string, SlideSource] => {
              const r = refs.get(ref)!;
              return [`${r.policyId}|${r.articleRef}`, { kind: "policy", title: r.policyTitle, clause: r.articleRef, policyId: r.policyId, ruleId: r.id }];
            }),
          ).values()],
          ...(s.from_instruction ? [INSTRUCTION_SOURCE] : []),
          ...[...new Set(s.public_sources as string[])].map(publicSource).filter((x): x is SlideSource => x !== null),
        ],
        };
      
}

function toQuiz(q: RawQuiz): SlideDeck["quiz"][number] {
  return {
    question: (q.question as string).trim(),
    options: (q.options as string[]).map((o) => o.trim()),
    answer_index: q.answer_index as number,
    explanation: (q.explanation as string).trim(),
    option_explanations: (q.option_explanations as string[]).map((x) => x.trim()),
    category: q.category as QuizCategory,
  };
}

/** 1枚のスライドの問題（validateDeck と差し込みで共通） */
function slideProblems(s: RawSlide, i: number, opts: { hasInstruction: boolean; policyRules: DeckPolicyRule[] }, refs: Map<string, DeckPolicyRule>): string[] {
  const p: string[] = [];
  if (!str(s.title) || !strs(s.bullets) || !str(s.narration)) return [`スライド${i + 1}：title・bullets・narration は必須です`];
  for (const x of slideTextProblems({ title: s.title, bullets: s.bullets, narration: s.narration })) p.push(`スライド${i + 1}：${x}`);
  const pub = Array.isArray(s.public_sources) ? s.public_sources : null;
  if (!pub || !pub.every((x) => (PUBLIC_SOURCE_KEYS as string[]).includes(x as string))) {
    p.push(`スライド${i + 1}：public_sources は決まった公開資料の一覧から選んでください`);
  } else if (s.section === "rule" && pub.length === 0) {
    p.push(`スライド${i + 1}：一般ルールのスライドには、根拠にした公開資料（public_sources）を1つ以上付けてください`);
  }
  if (typeof s.from_instruction !== "boolean") p.push(`スライド${i + 1}：from_instruction を指定してください`);
  else if (s.from_instruction && !opts.hasInstruction) p.push(`スライド${i + 1}：追加指示がないので from_instruction は false にしてください`);
  const pol = Array.isArray(s.policy_rules) ? s.policy_rules : null;
  if (!pol || !pol.every((x) => refs.has(x as string))) {
    p.push(
      opts.policyRules.length > 0
        ? `スライド${i + 1}：policy_rules には <company_policy> の番号（${[...refs.keys()].join("・")}）だけを入れてください`
        : `スライド${i + 1}：社内規定がないので policy_rules は空にしてください`,
    );
  } else if (s.section === "company_rule" && !s.from_instruction && pol.length === 0) {
    p.push(`スライド${i + 1}：自社のルールのスライドは、追加指示（from_instruction）か社内規定（policy_rules）を根拠にしてください`);
  }
  return p;
}

/** 1問の問題（validateDeck と差し込みで共通） */
function quizProblems(q: RawQuiz, i: number): string[] {
  const p: string[] = [];
  const L = DECK_LIMITS;
  if (!str(q.question)) p.push(`問${i + 1}：question が空です`);
  const n = strs(q.options) ? q.options.length : 0;
  if (n < L.options.min || n > L.options.max) p.push(`問${i + 1}：選択肢は ${L.options.min}〜${L.options.max} 個にしてください`);
  if (!Number.isInteger(q.answer_index) || (q.answer_index as number) < 0 || (q.answer_index as number) >= n) {
    p.push(`問${i + 1}：answer_index が選択肢の範囲外です`);
  }
  if (!str(q.explanation)) p.push(`問${i + 1}：explanation が空です`);
  if (!strs(q.option_explanations) || q.option_explanations.length !== n) p.push(`問${i + 1}：option_explanations は選択肢と同じ数にしてください`);
  if (!QUIZ_CATEGORIES.some((c) => c.key === q.category)) p.push(`問${i + 1}：category が決まった値ではありません`);
  return p;
}

/**
 * 標準教材への差し込み（T14）の確認：自社のルールのスライド 1〜maxSlides 枚と、追加の問題 1〜maxQuiz 問
 */
export function validateAddition(
  raw: unknown,
  opts: { hasInstruction: boolean; policyRules: DeckPolicyRule[]; maxSlides: number; maxQuiz: number },
): { ok: true; slides: SlideDeck["slides"]; quiz: SlideDeck["quiz"] } | { ok: false; problems: string[] } {
  const r = (raw ?? {}) as { slides?: unknown; quiz?: unknown };
  const refs = new Map(opts.policyRules.map((x) => [x.ref, x]));
  const slides = (Array.isArray(r.slides) ? r.slides : []) as RawSlide[];
  const quiz = (Array.isArray(r.quiz) ? r.quiz : []) as RawQuiz[];
  const p: string[] = [];
  if (slides.length < 1 || slides.length > opts.maxSlides) p.push(`自社のルールのスライドは 1〜${opts.maxSlides} 枚にしてください（今は ${slides.length} 枚）`);
  if (quiz.length < 1 || quiz.length > opts.maxQuiz) p.push(`追加の問題は 1〜${opts.maxQuiz} 問にしてください（今は ${quiz.length} 問）`);
  slides.forEach((s, i) => {
    if (s.section !== "company_rule") p.push(`スライド${i + 1}：section は company_rule にしてください`);
    p.push(...slideProblems(s, i, opts, refs));
  });
  quiz.forEach((q, i) => p.push(...quizProblems(q, i)));
  if (p.length > 0) return { ok: false, problems: p.slice(0, 20) };
  return { ok: true, slides: slides.map((s) => toSlide(s, refs)), quiz: quiz.map(toQuiz) };
}
