/**
 * 生成結果の形（JSON スキーマ）と、形式・分量の確認。
 * API の構造化出力でスキーマに沿った JSON を受け取り、件数などスキーマで表せない条件はここで確かめる。
 * 合わなければ理由を添えて再試行する（lib/ai/generate.ts）。
 */
import { charCount, type CompanyRuleMode, QUIZ_CATEGORIES, QUIZ_LIMITS, SECTIONS, slideTextProblems, structureProblems } from "@/lib/deck-rules";
import { INSTRUCTION_SOURCE, PUBLIC_SOURCE_KEYS, publicSource } from "@/lib/sources";
import type { QuizCategory, SlideDeck, SlideLayout, SlideSection, SlideSource } from "@/lib/types";

const LAYOUTS: SlideLayout[] = ["bullets", "flow", "compare"];

export const DECK_LIMITS = { quiz: QUIZ_LIMITS.questions, options: QUIZ_LIMITS.options };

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
      },
    },
    quiz: {
      type: "array",
      items: {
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
      },
    },
  },
} as const;

type Raw = {
  title?: unknown; description?: unknown; estimated_minutes?: unknown;
  slides?: { section?: unknown; layout?: unknown; title?: unknown; bullets?: unknown; emphasis?: unknown; narration?: unknown; public_sources?: unknown; from_instruction?: unknown; policy_rules?: unknown }[];
  quiz?: { category?: unknown; question?: unknown; options?: unknown; answer_index?: unknown; explanation?: unknown; option_explanations?: unknown }[];
};

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(str);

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
  opts: { hasInstruction: boolean; policyRules: DeckPolicyRule[] },
): { ok: true; deck: SlideDeck } | { ok: false; problems: string[] } {
  const hasCompanyRule = opts.hasInstruction;
  const mode: CompanyRuleMode = opts.hasInstruction ? "required" : opts.policyRules.length > 0 ? "optional" : "none";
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
    p.push(...structureProblems(slides.map((x) => x.section as SlideSection), mode));
  } else {
    p.push("各スライドの section を指定してください");
  }
  slides.forEach((s, i) => {
    if (!str(s.title) || !strs(s.bullets) || !str(s.narration)) {
      p.push(`スライド${i + 1}：title・bullets・narration は必須です`);
      return;
    }
    for (const x of slideTextProblems({ title: s.title, bullets: s.bullets, narration: s.narration })) p.push(`スライド${i + 1}：${x}`);
    const pub = Array.isArray(s.public_sources) ? s.public_sources : null;
    if (!pub || !pub.every((x) => (PUBLIC_SOURCE_KEYS as string[]).includes(x as string))) {
      p.push(`スライド${i + 1}：public_sources は決まった公開資料の一覧から選んでください`);
    } else if (s.section === "rule" && pub.length === 0) {
      p.push(`スライド${i + 1}：一般ルールのスライドには、根拠にした公開資料（public_sources）を1つ以上付けてください`);
    }
    if (typeof s.from_instruction !== "boolean") p.push(`スライド${i + 1}：from_instruction を指定してください`);
    else if (s.from_instruction && !hasCompanyRule) p.push(`スライド${i + 1}：追加指示がないので from_instruction は false にしてください`);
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
    if (!strs(q.option_explanations) || q.option_explanations.length !== n) p.push(`問${i + 1}：option_explanations は選択肢と同じ数にしてください`);
    if (!QUIZ_CATEGORIES.some((c) => c.key === q.category)) p.push(`問${i + 1}：category が決まった値ではありません`);
  });
  // 正解の位置が偏りすぎない（全問同じ位置は不可）
  const pos = new Set(quiz.map((q) => q.answer_index));
  if (quiz.length >= 4 && pos.size === 1) p.push("正解の位置（answer_index）がすべて同じです。問題ごとにばらつかせてください");
  if (p.length > 0) return { ok: false, problems: p.slice(0, 20) };
  return {
    ok: true,
    deck: {
      keyword,
      title: (r.title as string).trim(),
      description: (r.description as string).trim(),
      estimated_minutes: minutes,
      slides: slides.map((s) => {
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
      }),
      quiz: quiz.map((q) => ({
        question: (q.question as string).trim(),
        options: (q.options as string[]).map((o) => o.trim()),
        answer_index: q.answer_index as number,
        explanation: (q.explanation as string).trim(),
        option_explanations: (q.option_explanations as string[]).map((x) => x.trim()),
        category: q.category as QuizCategory,
      })),
    },
  };
}
