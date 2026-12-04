/**
 * Claude API で教材（スライドとクイズ）を生成する。
 * - 構造化出力（JSON スキーマ）で受け取り、件数など足りない条件は validateDeck で確かめ、合わなければ理由を添えて再試行
 * - ストリーミングで受け取り、書き進んだ量を進行表示に使う
 * - 安全上の理由で断られたときは、サーバー側の代替モデル（AI_FALLBACK_MODELS。未設定なら既定）が続きを引き受ける。
 *   そのとき実際に作ったモデル（応答の model）を記録し、トークン数は試行ごとの合計（usage.iterations）にする
 */
import "server-only";

import Anthropic from "@anthropic-ai/sdk";

import type { SlideDeck } from "@/lib/types";

import { aiConfig } from "./config";
import { buildUserPrompt, SYSTEM } from "./prompts";
import { DECK_JSON_SCHEMA, type DeckPolicyRule, validateDeck } from "./schema";

export type GenerateProgress =
  | { type: "attempt"; attempt: number; maxAttempts: number }
  | { type: "writing"; slides: number; questions: number }
  | { type: "checking" }
  | { type: "retry"; reason: string }
  | { type: "fallback"; model: string };

export interface GenerateInput {
  keyword: string;
  instruction?: string;
  companyName?: string | null;
  /** 自社の有効な社内規定のルール（T13。確認・有効化されたものだけ） */
  policyRules?: PolicyRuleInput[];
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
}

/** 書きかけの JSON から、何枚目・何問目まで来たかを数える（進行表示用の目安） */
function countSoFar(json: string): { slides: number; questions: number } {
  return {
    slides: (json.match(/"narration"\s*:/g) ?? []).length,
    questions: (json.match(/"answer_index"\s*:/g) ?? []).length,
  };
}

export async function generateDeck(
  input: GenerateInput,
  onProgress: (p: GenerateProgress) => void,
  signal?: AbortSignal,
): Promise<GenerateOutcome> {
  const cfg = aiConfig();
  const base = { deck: null, attempts: 0, inputTokens: 0, outputTokens: 0, model: cfg.model ?? "" };
  if (!cfg.model || !cfg.hasKey) {
    return { ...base, status: "failed", error: "AI の設定（ANTHROPIC_MODEL / ANTHROPIC_API_KEY）がされていません" };
  }
  const client = new Anthropic();
  const policyRules: DeckPolicyRule[] = (input.policyRules ?? []).map((r, i) => ({
    ref: `P${i + 1}`, id: r.id, policyId: r.policyId, policyTitle: r.policyTitle, articleRef: r.articleRef,
  }));
  const vopts = { hasInstruction: Boolean(input.instruction?.trim()), policyRules };
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: buildUserPrompt(input) }];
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
          output_config: { effort: cfg.effort, format: { type: "json_schema", schema: DECK_JSON_SCHEMA } },
          messages,
        },
        { signal },
      );
      stream.on("text", (delta) => {
        text += delta;
        const now = countSoFar(text);
        if (now.slides !== last.slides || now.questions !== last.questions) {
          last = now;
          onProgress({ type: "writing", ...now });
        }
      });
      message = await stream.finalMessage();
    } catch (e) {
      const reason = signal?.aborted
        ? "生成に時間がかかりすぎたため打ち切りました。もう一度お試しください"
        : e instanceof Anthropic.AuthenticationError
          ? "AI の API キーが正しくありません"
          : e instanceof Anthropic.RateLimitError
            ? "AI の利用が混み合っています。少し待ってからやり直してください"
            : e instanceof Anthropic.APIError
              ? `AI の呼び出しに失敗しました（${e.status ?? "通信エラー"}）`
              : signal?.aborted
                ? "生成に時間がかかりすぎたため打ち切りました。もう一度お試しください"
                : "AI の呼び出しに失敗しました";
      return { status: "failed", deck: null, model, attempts: attempt, inputTokens, outputTokens, error: reason };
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

    if (message.stop_reason === "refusal") {
      return {
        status: "failed", deck: null, model, attempts: attempt, inputTokens, outputTokens,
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
    const problems =
      message.stop_reason === "max_tokens"
        ? ["出力が長すぎて途中で切れました。スライドとナレーションを短くしてください"]
        : parsed === null
          ? ["JSON として読み取れませんでした"]
          : (() => {
              const v = validateDeck(parsed, input.keyword, vopts);
              return v.ok ? null : v.problems;
            })();
    if (!problems) {
      const v = validateDeck(parsed, input.keyword, vopts);
      if (v.ok) return { status: "succeeded", deck: v.deck, model, attempts: attempt, inputTokens, outputTokens, error: null };
    }
    lastProblem = (problems ?? []).join(" / ");
    if (attempt < cfg.maxAttempts && Date.now() - startedAt < cfg.retryDeadlineMs) {
      onProgress({ type: "retry", reason: (problems ?? [])[0] ?? "形式が合いませんでした" });
      // 作り直しは新しい1回の依頼として送る（前回の出力と問題点を添える。会話の履歴は使わない）
      const list = (problems ?? []).map((x) => `- ${x}`).join(String.fromCharCode(10));
      const retryPrompt = [
        buildUserPrompt(input),
        "前回の出力には次の問題がありました。直した教材全体を、同じ JSON の形で出してください。",
        list,
        `<previous_output>${body.slice(0, 30000)}</previous_output>`,
      ].join(String.fromCharCode(10, 10));
      messages.splice(0, messages.length, { role: "user", content: retryPrompt });
    }
  }
  return {
    status: "invalid_output", deck: null, model, attempts: attemptsUsed, inputTokens, outputTokens,
    error: `AI の出力が教材の形式に合いませんでした（${lastProblem.slice(0, 200)}）。もう一度お試しください`,
  };
}
