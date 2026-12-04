/**
 * Claude API で教材（スライドとクイズ）を生成する。
 * - 構造化出力（JSON スキーマ）で受け取り、件数など足りない条件は validateDeck で確かめ、合わなければ理由を添えて再試行
 * - ストリーミングで受け取り、書き進んだ量を進行表示に使う
 * - 安全上の理由で断られたときは、サーバー側の代替モデル（fallbacks: "default"）が続きを引き受ける
 */
import "server-only";

import Anthropic from "@anthropic-ai/sdk";

import type { SlideDeck } from "@/lib/types";

import { aiConfig } from "./config";
import { buildUserPrompt, SYSTEM } from "./prompts";
import { DECK_JSON_SCHEMA, validateDeck } from "./schema";

export type GenerateProgress =
  | { type: "attempt"; attempt: number; maxAttempts: number }
  | { type: "writing"; slides: number; questions: number }
  | { type: "checking" }
  | { type: "retry"; reason: string };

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
  input: { keyword: string; instruction?: string; companyName?: string | null },
  onProgress: (p: GenerateProgress) => void,
  signal?: AbortSignal,
): Promise<GenerateOutcome> {
  const cfg = aiConfig();
  const base = { deck: null, attempts: 0, inputTokens: 0, outputTokens: 0, model: cfg.model ?? "" };
  if (!cfg.model || !cfg.hasKey) {
    return { ...base, status: "failed", error: "AI の設定（ANTHROPIC_MODEL / ANTHROPIC_API_KEY）がされていません" };
  }
  const client = new Anthropic();
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: buildUserPrompt(input) }];
  let inputTokens = 0;
  let outputTokens = 0;
  let model = cfg.model;
  let lastProblem = "";

  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
    onProgress({ type: "attempt", attempt, maxAttempts: cfg.maxAttempts });
    let text = "";
    let last = { slides: -1, questions: -1 };
    let message: Anthropic.Beta.BetaMessage;
    try {
      const stream = client.beta.messages.stream(
        {
          model: cfg.model,
          max_tokens: cfg.maxTokens,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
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
      const reason =
        e instanceof Anthropic.AuthenticationError
          ? "AI の API キーが正しくありません"
          : e instanceof Anthropic.RateLimitError
            ? "AI の利用が混み合っています。少し待ってからやり直してください"
            : e instanceof Anthropic.APIError
              ? `AI の呼び出しに失敗しました（${e.status ?? "通信エラー"}）`
              : signal?.aborted
                ? "生成を中止しました"
                : "AI の呼び出しに失敗しました";
      return { status: "failed", deck: null, model, attempts: attempt, inputTokens, outputTokens, error: reason };
    }

    inputTokens += message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0);
    outputTokens += message.usage.output_tokens;
    model = message.model;

    if (message.stop_reason === "refusal") {
      return {
        status: "failed", deck: null, model, attempts: attempt, inputTokens, outputTokens,
        error: "このテーマは AI が安全上の理由で作成を断りました。テーマや追加指示の書き方を変えてください",
      };
    }
    onProgress({ type: "checking" });
    const body = message.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")?.text ?? "";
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
              const v = validateDeck(parsed, input.keyword);
              return v.ok ? null : v.problems;
            })();
    if (!problems) {
      const v = validateDeck(parsed, input.keyword);
      if (v.ok) return { status: "succeeded", deck: v.deck, model, attempts: attempt, inputTokens, outputTokens, error: null };
    }
    lastProblem = (problems ?? []).join(" / ");
    if (attempt < cfg.maxAttempts) {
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
    status: "invalid_output", deck: null, model, attempts: cfg.maxAttempts, inputTokens, outputTokens,
    error: `AI の出力が教材の形式に合いませんでした（${lastProblem.slice(0, 200)}）。もう一度お試しください`,
  };
}
