/**
 * Claude API で教材（スライドとクイズ）を生成する。
 * - 構造化出力（JSON スキーマ）で受け取り、件数など足りない条件は validateDeck で確かめ、合わなければ理由を添えて再試行
 * - ストリーミングで受け取り、書き進んだ量を進行表示に使う
 * - 安全上の理由で断られたときは、サーバー側の代替モデル（AI_FALLBACK_MODELS。未設定なら既定）が続きを引き受ける。
 *   そのとき実際に作ったモデル（応答の model）を記録し、トークン数は試行ごとの合計（usage.iterations）にする
 */
import "server-only";

import Anthropic from "@anthropic-ai/sdk";

import { QUIZ_LIMITS, TEXT_LIMITS } from "@/lib/deck-rules";
import { DEFAULT_GENERATE_OPTIONS, type GenerateOptions } from "@/lib/generate-options";
import type { SlideDeck } from "@/lib/types";

import { aiConfig } from "./config";
import { buildAdditionPrompt, buildUserPrompt, SYSTEM } from "./prompts";
import { ADDITION_JSON_SCHEMA, deckJsonSchema, type DeckPolicyRule, fitDeckOutput, normalizeDeckOutput, validateAddition, validateDeck } from "./schema";
import { type AiHooks, apiErrorSummary, callFromMessage, errorCodeOf, failedCall } from "./usage";

export type GenerateProgress =
  | { type: "attempt"; attempt: number; maxAttempts: number }
  | { type: "writing"; slides: number; questions: number }
  | { type: "checking" }
  | { type: "retry"; reason: string }
  | { type: "fallback"; model: string };

export interface GenerateInput {
  keyword: string;
  /** 扱う範囲（運営が決めたテーマの説明。標準教材で使う。自社のルールとしては扱わない） */
  outline?: string;
  /** 全社共通の標準教材として作る（自社のルールの部を作らない） */
  standard?: boolean;
  instruction?: string;
  companyName?: string | null;
  /** 自社の有効な社内規定のルール（T13。確認・有効化されたものだけ） */
  policyRules?: PolicyRuleInput[];
  /** 教材の長さ・確認テストの問題数・対象（省くと既定：標準・8問・全社員向け） */
  options?: GenerateOptions;
}

export interface PolicyRuleInput {
  id: string;
  policyId: string;
  policyTitle: string;
  category: string;
  value: string;
  articleRef: string;
}

export interface GenerateOutcome {
  status: "succeeded" | "failed" | "invalid_output";
  deck: SlideDeck | null;
  model: string;
  attempts: number;
  inputTokens: number;
  outputTokens: number;
  /** 画面に出す理由（日本語） */
  error: string | null;
  /** 枚数・問題数を設定に合わせるためにしたこと（作り直さずに削った・足した。記録用） */
  adjustments?: string[];
}

/** 書きかけの JSON から、何枚目・何問目まで来たかを数える（進行表示用の目安） */
function countSoFar(json: string): { slides: number; questions: number } {
  return {
    slides: (json.match(/"narration"\s*:/g) ?? []).length,
    questions: (json.match(/"answer_index"\s*:/g) ?? []).length,
  };
}

/** 構造化出力の呼び出しを、形式の確認と作り直し（最大 AI_MAX_ATTEMPTS 回）つきで行う。教材の生成と差し込みで共通 */
async function runStructured<T>(
  opts: {
    schema: Record<string, unknown>;
    firstPrompt: string;
    validate: (parsed: unknown) => { ok: true; value: T } | { ok: false; problems: string[] };
    count: (json: string) => { slides: number; questions: number };
    invalidMessage: string;
  },
  onProgress: (p: GenerateProgress) => void,
  signal?: AbortSignal,
  hooks: AiHooks = {},
): Promise<{ status: GenerateOutcome["status"]; value: T | null; model: string; attempts: number; inputTokens: number; outputTokens: number; error: string | null }> {
  const cfg = aiConfig();
  if (!cfg.model || !cfg.hasKey) {
    return { status: "failed", value: null, model: cfg.model ?? "", attempts: 0, inputTokens: 0, outputTokens: 0, error: "AI の設定（ANTHROPIC_MODEL / ANTHROPIC_API_KEY）がされていません" };
  }
  const client = hooks.client ?? new Anthropic();
  // 呼び出しごとの使用量の記録（API 使用量の画面用）。記録の失敗で生成を止めない
  const report = (c: Parameters<NonNullable<AiHooks["onCall"]>>[0]) => {
    try {
      hooks.onCall?.(c);
    } catch {
      // 記録できなくても続ける
    }
  };
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: opts.firstPrompt }];
  let inputTokens = 0;
  let outputTokens = 0;
  let model = cfg.model;
  let lastProblem = "";
  let attemptsUsed = 0;
  const startedAt = Date.now();

  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
    if (attempt > 1 && Date.now() - startedAt >= cfg.retryDeadlineMs) break; // 作り直す時間が残っていない
    attemptsUsed = attempt;
    onProgress({ type: "attempt", attempt, maxAttempts: cfg.maxAttempts });
    let text = "";
    let last = { slides: -1, questions: -1 };
    let message: Anthropic.Beta.BetaMessage;
    const callStartedAt = Date.now();
    try {
      const stream = client.beta.messages.stream(
        {
          model: cfg.model,
          max_tokens: cfg.maxTokens,
          ...(cfg.fallbacks
            ? {
                betas: ["server-side-fallback-2026-07-01"],
                fallbacks: cfg.fallbacks === "default" ? "default" : cfg.fallbacks.map((m) => ({ model: m })),
              }
            : {}),
          system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
          output_config: { effort: cfg.effort, format: { type: "json_schema", schema: opts.schema } },
          messages,
        },
        { signal },
      );
      stream.on("text", (delta) => {
        text += delta;
        const now = opts.count(text);
        if (now.slides !== last.slides || now.questions !== last.questions) {
          last = now;
          onProgress({ type: "writing", ...now });
        }
      });
      message = await stream.finalMessage();
    } catch (e) {
      // 断られた理由（エラーの種類とメッセージ）をログに残す。プロンプトや教材の中身は残さない
      if (!signal?.aborted) console.warn(`[ai] API エラー（${attempt}回目）：${apiErrorSummary(e)}`);
      report(failedCall({ attempt, requestedModel: cfg.model, errorCode: errorCodeOf(e, Boolean(signal?.aborted)), durationMs: Date.now() - callStartedAt }));
      const reason = signal?.aborted
        ? "生成に時間がかかりすぎたため打ち切りました。もう一度お試しください"
        : e instanceof Anthropic.AuthenticationError
          ? "AI の API キーが正しくありません"
          : e instanceof Anthropic.RateLimitError
            ? "AI の利用が混み合っています。少し待ってからやり直してください"
            : e instanceof Anthropic.APIError
              ? `AI の呼び出しに失敗しました（${e.status ?? "通信エラー"}）`
              : "AI の呼び出しに失敗しました";
      return { status: "failed", value: null, model, attempts: attempt, inputTokens, outputTokens, error: reason };
    }

    // 代替モデルが動いたときは、断ったモデルの分も含めて試行ごとに合計する（上の usage は最後の試行の分だけ）
    const its = message.usage.iterations ?? [];
    const parts = its.length > 0 ? its : [message.usage];
    for (const u of parts) {
      inputTokens += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      outputTokens += u.output_tokens ?? 0;
    }
    // 応答の model は実際に作ったモデル（代替したときは代替モデル）
    model = message.model;
    if (its.some((u) => u.type === "fallback_message")) {
      console.info(`[ai] 代替モデルが生成：${message.model}`);
      onProgress({ type: "fallback", model: message.model });
    }

    const call = (status: "succeeded" | "invalid_output" | "refused") =>
      report(callFromMessage(message, { attempt, requestedModel: cfg.model!, status, durationMs: Date.now() - callStartedAt }));
    if (message.stop_reason === "refusal") {
      call("refused");
      return {
        status: "failed", value: null, model, attempts: attempt, inputTokens, outputTokens,
        error: "このテーマは AI が安全上の理由で作成を断りました。テーマや追加指示の書き方を変えてください",
      };
    }
    onProgress({ type: "checking" });
    // 途中で代替したときは、断ったモデルの書きかけに続けて代替モデルが書くので、本文の文字をつなげて読む
    const body = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
    let problems: string[];
    if (message.stop_reason === "max_tokens") problems = ["出力が長すぎて途中で切れました。スライドとナレーションを短くしてください"];
    else if (parsed === null) problems = ["JSON として読み取れませんでした"];
    else {
      const v = opts.validate(parsed);
      if (v.ok) {
        call("succeeded");
        return { status: "succeeded", value: v.value, model, attempts: attempt, inputTokens, outputTokens, error: null };
      }
      problems = v.problems;
    }
    call("invalid_output");
    lastProblem = problems.join(" / ");
    if (attempt < cfg.maxAttempts && Date.now() - startedAt < cfg.retryDeadlineMs) {
      onProgress({ type: "retry", reason: problems[0] ?? "形式が合いませんでした" });
      // 作り直しは新しい1回の依頼として送る（前回の出力と問題点を添える。会話の履歴は使わない）
      const list = problems.map((x) => `- ${x}`).join(String.fromCharCode(10));
      const retryPrompt = [
        opts.firstPrompt,
        "前回の出力には次の問題がありました。直した全体を、同じ JSON の形で出してください。",
        list,
        `<previous_output>${body.slice(0, 30000)}</previous_output>`,
      ].join(String.fromCharCode(10, 10));
      messages.splice(0, messages.length, { role: "user", content: retryPrompt });
    }
  }
  return {
    status: "invalid_output", value: null, model, attempts: attemptsUsed, inputTokens, outputTokens,
    error: `${opts.invalidMessage}（${lastProblem.slice(0, 200)}）。もう一度お試しください`,
  };
}

function policyRefs(input: { policyRules?: PolicyRuleInput[] }): DeckPolicyRule[] {
  return (input.policyRules ?? []).map((r, i) => ({
    ref: `P${i + 1}`, id: r.id, policyId: r.policyId, policyTitle: r.policyTitle, articleRef: r.articleRef,
  }));
}

export async function generateDeck(
  input: GenerateInput,
  onProgress: (p: GenerateProgress) => void,
  signal?: AbortSignal,
  hooks: AiHooks = {},
): Promise<GenerateOutcome> {
  const options = input.options ?? DEFAULT_GENERATE_OPTIONS;
  const spec = { length: options.length, quizCount: options.quizCount };
  const vopts = input.standard
    ? { hasInstruction: false, policyRules: [], standard: true, ...spec }
    : { hasInstruction: Boolean(input.instruction?.trim()), policyRules: policyRefs(input), ...spec };
  let adjustments: string[] = [];
  const r = await runStructured(
    {
      // 枚数と問題数は出力の形（s01〜・q01〜）で決める
      schema: deckJsonSchema(spec),
      firstPrompt: buildUserPrompt({ ...input, options }),
      validate: (parsed) => {
        // 数が合わないときは作り直さずに、削るか（予備の問題・スライドの分割で）足して合わせる
        const fitted = fitDeckOutput(normalizeDeckOutput(parsed), { ...spec, standard: input.standard });
        const v = validateDeck(fitted.deck, input.keyword, vopts);
        if (v.ok) adjustments = fitted.adjustments;
        return v.ok ? { ok: true, value: v.deck } : v;
      },
      // 予備の問題は進み具合に数えない
      count: (json) => {
        const c = countSoFar(json);
        return { slides: c.slides, questions: Math.min(c.questions, options.quizCount) };
      },
      invalidMessage: "AI の出力が教材の形式に合いませんでした",
    },
    onProgress,
    signal,
    hooks,
  );
  return {
    status: r.status, deck: r.value, model: r.model, attempts: r.attempts, inputTokens: r.inputTokens, outputTokens: r.outputTokens, error: r.error,
    ...(adjustments.length > 0 ? { adjustments } : {}),
  };
}

/**
 * 標準教材への自社規定の差し込み（T14）。標準教材の中身はそのまま使い、AI には「自社のルール」のスライドと
 * 追加の確認問題だけを作らせる（毎回ゼロから生成しない）。まとめのスライドの前に入れ、問題は最後に足す
 */
export async function customizeDeck(
  input: { base: SlideDeck; instruction?: string; companyName?: string | null; policyRules?: PolicyRuleInput[] },
  onProgress: (p: GenerateProgress) => void,
  signal?: AbortSignal,
  hooks: AiHooks = {},
): Promise<GenerateOutcome> {
  const L = TEXT_LIMITS;
  const maxSlides = Math.min(2, L.slides.max - input.base.slides.length);
  const maxQuiz = Math.min(2, QUIZ_LIMITS.questions.max - input.base.quiz.length);
  const fail = (error: string): GenerateOutcome => ({ status: "failed", deck: null, model: aiConfig().model ?? "", attempts: 0, inputTokens: 0, outputTokens: 0, error });
  if (maxSlides < 1 || maxQuiz < 1) return fail("この教材にはスライドか問題を足す余地がありません（スライドは12枚、問題は10問まで）");
  const vopts = { hasInstruction: Boolean(input.instruction?.trim()), policyRules: policyRefs(input), maxSlides, maxQuiz };
  if (!vopts.hasInstruction && vopts.policyRules.length === 0) return fail("差し込む自社のルールがありません（社内規定を有効にするか、追加指示を入力してください）");
  const r = await runStructured(
    {
      schema: ADDITION_JSON_SCHEMA,
      firstPrompt: buildAdditionPrompt({ ...input, maxSlides, maxQuiz }),
      validate: (parsed) => {
        const v = validateAddition(parsed, vopts);
        return v.ok ? { ok: true, value: v } : v;
      },
      count: countSoFar,
      invalidMessage: "AI の出力が差し込みの形式に合いませんでした",
    },
    onProgress,
    signal,
    hooks,
  );
  if (!r.value) return { status: r.status, deck: null, model: r.model, attempts: r.attempts, inputTokens: r.inputTokens, outputTokens: r.outputTokens, error: r.error };
  const base = input.base;
  const at = (() => {
    const i = base.slides.findIndex((s) => s.section === "summary");
    return i >= 0 ? i : base.slides.length > 1 ? base.slides.length - 1 : base.slides.length;
  })();
  const deck: SlideDeck = {
    ...base,
    slides: [...base.slides.slice(0, at), ...r.value.slides, ...base.slides.slice(at)],
    quiz: [...base.quiz, ...r.value.quiz],
    estimated_minutes: (base.estimated_minutes ?? 10) + 2,
  };
  return { status: "succeeded", deck, model: r.model, attempts: r.attempts, inputTokens: r.inputTokens, outputTokens: r.outputTokens, error: null };
}
