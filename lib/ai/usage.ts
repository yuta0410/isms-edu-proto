/**
 * Claude API の呼び出し1回分の使用量（ai_api_calls に1行で記録する中身）を、応答の usage から作る。
 * プロンプトや AI の返答の中身は扱わない（件数・トークン数・モデル名・エラーの種類だけ）。
 * DB やサーバーの機能を使わないので、自動テスト（scripts/test/ai-usage.ts）からも直接呼べる。
 */
import type Anthropic from "@anthropic-ai/sdk";

import { costUsd, priceTable, type ModelPrice, type TokenUsage } from "./pricing";

export type ApiCallStatus = "succeeded" | "invalid_output" | "refused" | "failed";

export interface ApiCallRecord {
  /** 同じ生成の中で何回目の呼び出しか（作り直しで増える） */
  attempt: number;
  /** 頼んだモデル */
  requestedModel: string;
  /** 実際に作ったモデル（代替したときは代替モデル。失敗で応答がないときは頼んだモデル） */
  model: string;
  /** 代替モデルが動いた数 */
  fallbackCount: number;
  status: ApiCallStatus;
  /** 失敗の種類（短い英数字。画面の文やエラーの中身は入れない） */
  errorCode: string | null;
  /** キャッシュを使わない入力 */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  durationMs: number;
  /** 料金の見込み（ドル）。単価のないモデルの分は 0 として足す */
  costUsd: number;
  /** すべてのモデルに単価があったか */
  priced: boolean;
}

/** 呼び出しごとの記録を受け取る先（記録に失敗しても生成は止めない） */
export type OnApiCall = (call: ApiCallRecord) => void;

/** AI の呼び出しの差し替え口。client は自動テストの模擬の呼び出し用（本番では渡さない） */
export interface AiHooks {
  client?: Anthropic;
  onCall?: OnApiCall;
}

/** 応答の usage の形（SDK の型に依存しないよう、使う項目だけ） */
interface UsageLike {
  type?: string;
  model?: string | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
}

export interface MessageLike {
  model: string;
  usage: UsageLike & { iterations?: UsageLike[] | null };
}

function tokensOf(u: UsageLike, model: string): TokenUsage {
  const write = u.cache_creation_input_tokens ?? 0;
  const w1h = Math.min(u.cache_creation?.ephemeral_1h_input_tokens ?? 0, write);
  return {
    model,
    input: u.input_tokens ?? 0,
    output: u.output_tokens ?? 0,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite5m: write - w1h,
    cacheWrite1h: w1h,
  };
}

/**
 * 応答から1回分の記録を作る。代替モデルが動いたときは、試行ごと（usage.iterations）にそのモデルの単価で計算して合計する
 * （上の usage は最後の試行の分だけのため）
 */
export function callFromMessage(
  m: MessageLike,
  opts: { attempt: number; requestedModel: string; status: ApiCallStatus; durationMs: number; prices?: Record<string, ModelPrice> },
): ApiCallRecord {
  const prices = opts.prices ?? priceTable();
  const its = m.usage.iterations ?? [];
  const parts = its.length > 0 ? its : [m.usage];
  let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, usd = 0;
  let priced = true;
  const models = new Set<string>();
  for (const u of parts) {
    const model = u.model || m.model;
    models.add(model);
    const t = tokensOf(u, model);
    input += t.input;
    output += t.output;
    cacheRead += t.cacheRead;
    cacheWrite += t.cacheWrite5m + t.cacheWrite1h;
    const c = costUsd(t, prices);
    if (c === null) priced = false;
    else usd += c;
  }
  models.delete(opts.requestedModel);
  const fallback = its.some((u) => u.type === "fallback_message") ? Math.max(models.size, 1) : 0;
  return {
    attempt: opts.attempt,
    requestedModel: opts.requestedModel,
    model: m.model,
    fallbackCount: fallback,
    status: opts.status,
    errorCode: opts.status === "refused" ? "refusal" : null,
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    durationMs: Math.max(0, Math.round(opts.durationMs)),
    costUsd: Math.round(usd * 1_000_000) / 1_000_000,
    priced,
  };
}

/** 応答のない失敗（通信の失敗・打ち切り・API のエラー）の記録。トークン数は 0（API から使用量が返らないため） */
export function failedCall(opts: { attempt: number; requestedModel: string; errorCode: string; durationMs: number }): ApiCallRecord {
  return {
    attempt: opts.attempt,
    requestedModel: opts.requestedModel,
    model: opts.requestedModel,
    fallbackCount: 0,
    status: "failed",
    errorCode: opts.errorCode.slice(0, 40),
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    durationMs: Math.max(0, Math.round(opts.durationMs)),
    costUsd: 0,
    priced: true,
  };
}

/** 例外から失敗の種類を作る（中身の文は使わない） */
export function errorCodeOf(e: unknown, aborted: boolean): string {
  if (aborted) return "aborted";
  const status = (e as { status?: unknown })?.status;
  if (typeof status === "number") return `http_${status}`;
  return "network";
}

/**
 * API のエラーをログに残す形にする：HTTP の状態・エラーの種類・メッセージ・依頼の ID。
 * プロンプトや教材の中身は入れない（Anthropic のエラーのメッセージは依頼の形の説明で、中身は含まない。念のため 300 文字まで）
 */
export function apiErrorSummary(e: unknown): string {
  const x = (e ?? {}) as { status?: unknown; error?: unknown; requestID?: unknown; message?: unknown; name?: unknown };
  const body = (x.error && typeof x.error === "object" ? x.error : {}) as { error?: { type?: unknown; message?: unknown }; type?: unknown; message?: unknown };
  const inner = body.error && typeof body.error === "object" ? body.error : body;
  const type = typeof inner.type === "string" ? inner.type : typeof x.name === "string" ? x.name : "unknown";
  const raw = typeof inner.message === "string" ? inner.message : typeof x.message === "string" ? x.message : "";
  const message = raw.replace(/\s+/g, " ").slice(0, 300);
  const status = typeof x.status === "number" ? x.status : "-";
  const id = typeof x.requestID === "string" ? ` request_id=${x.requestID}` : "";
  return `status=${status} type=${type}${id} message=${message}`;
}

/** app.record_ai_call に渡す値（順番どおり。feature と generation_id は呼ぶ側が先頭に付ける） */
export function recordParams(c: ApiCallRecord) {
  return [
    c.attempt, c.requestedModel, c.model, c.fallbackCount, c.status, c.errorCode,
    c.inputTokens, c.outputTokens, c.cacheReadTokens, c.cacheWriteTokens, c.durationMs, c.costUsd,
  ] as const;
}
