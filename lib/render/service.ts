/**
 * 動画の書き出しの依頼と、完了の知らせの受け取り（流れだけ。DB・R2・メール・HTTP は deps で渡す）。
 * アプリでは lib/dal/render-jobs.ts が本物をつなぎ、自動テスト（scripts/test/render.ts）は模擬をつなぐ。
 */
import type { MailMessage } from "@/lib/email/send";
import { renderDoneMail } from "@/lib/email/templates";
import type { SlideDeck } from "@/lib/types";

import {
  buildRenderLesson,
  parseCallback,
  RENDER_CONTRACT_VERSION,
  RENDER_VOICE,
  verifySignature,
  voiceLabel,
  type RenderCallback,
  type RenderConfig,
  type RenderRequest,
} from "./contract";

export interface RequestedJob {
  jobId: string;
  tenantId: string | null;
  contentHash: string;
  outputKey: string;
}

export interface FinishResult {
  applied: boolean;
  status: string;
  requesterEmail: string | null;
  requesterName: string | null;
  courseTitle: string;
  versionNo: number;
}

/** DB の操作（app.request_render などの関数を呼ぶ） */
export interface RenderStore {
  /** ログイン中の管理者として依頼を作る（プラン・同時に1本・版の確認は DB） */
  request(versionId: string, voice: string, timeoutMinutes: number, contentHash: string): Promise<RequestedJob>;
  mark(jobId: string, status: "rendering" | "failed", error: string | null): Promise<boolean>;
  target(jobId: string): Promise<{ outputKey: string; status: string } | null>;
  finish(jobId: string, cb: RenderCallback, sha256: string | null, voiceCredit: string | null): Promise<FinishResult>;
  /** サーバーが混んでいた（429）：順番待ちにする（上限を超えたら失敗）。payload は送る本文（最初だけ保存） */
  defer(jobId: string, retrySeconds: number, maxAttempts: number, payload: RenderRequest): Promise<{ status: string; attempt: number; retryAt: string | null }>;
  /** 依頼し直す時刻を過ぎた順番待ちを取り出す（取り出したものはしばらく二重に取り出されない） */
  claimDue(limit: number, leaseSeconds: number): Promise<{ jobId: string; attempt: number; payload: RenderRequest | null }[]>;
}

export interface StartDeps {
  store: RenderStore;
  config: RenderConfig;
  bucket: string;
  /** 完了の知らせを受ける URL（{アプリの URL}/api/render/callback） */
  callbackUrl: string;
  fetch: typeof fetch;
}

export type StartResult =
  | { ok: true; jobId: string; status: "rendering" | "queued" | "failed"; error?: string; retryAt?: string | null }
  | { ok: false; error: string };

/** Retry-After（秒）を読む。なければ既定、範囲外は設定の最小〜最大に収める */
export function retryAfterSeconds(header: string | null, config: Pick<RenderConfig, "retryMinSec" | "retryMaxSec">, fallback = 120): number {
  const n = header && /^\d+$/.test(header.trim()) ? Number(header.trim()) : fallback;
  return Math.min(Math.max(n, config.retryMinSec), config.retryMaxSec);
}

type DispatchResult = { kind: "accepted" } | { kind: "busy"; retrySeconds: number } | { kind: "failed"; error: string };

/** サーバーに本文を送る（202＝受け付けた、429＝混んでいる、それ以外・つながらない＝失敗） */
async function dispatch(deps: Pick<StartDeps, "config" | "fetch">, body: RenderRequest): Promise<DispatchResult> {
  try {
    const res = await deps.fetch(`${deps.config.workerUrl}/render`, {
      method: "POST",
      headers: { Authorization: `Bearer ${deps.config.workerSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429) return { kind: "busy", retrySeconds: retryAfterSeconds(res.headers.get("retry-after"), deps.config) };
    if (res.ok) return { kind: "accepted" };
    return { kind: "failed", error: `書き出し用のサーバーが依頼を受け付けませんでした（HTTP ${res.status}）` };
  } catch (e) {
    return { kind: "failed", error: `書き出し用のサーバーにつながりませんでした（${e instanceof Error ? e.name : "unknown"}）` };
  }
}

/** 送った結果を記録する（受け付けた → 書き出し中、混んでいる → 順番待ち、それ以外 → 失敗） */
async function record(deps: Pick<StartDeps, "store" | "config">, jobId: string, body: RenderRequest, r: DispatchResult): Promise<StartResult> {
  if (r.kind === "accepted") {
    // 送ったあとすぐに完了の知らせが届いていれば、mark は何もしない（完了・失敗がそのまま残る）
    await deps.store.mark(jobId, "rendering", null);
    return { ok: true, jobId, status: "rendering" };
  }
  if (r.kind === "busy") {
    const d = await deps.store.defer(jobId, r.retrySeconds, deps.config.retryMaxAttempts, body);
    return d.status === "failed"
      ? { ok: true, jobId, status: "failed", error: "書き出し用のサーバーが混み合っていて、受け付けられませんでした" }
      : { ok: true, jobId, status: "queued", retryAt: d.retryAt };
  }
  await deps.store.mark(jobId, "failed", r.error);
  return { ok: true, jobId, status: "failed", error: r.error };
}

/** DB のエラーの文（日本語で書いたもの）をそのまま画面に出す。それ以外は決まった文 */
function dbMessage(e: unknown): string {
  const err = e as { cause?: { message?: string; code?: string }; message?: string; code?: string };
  const code = err?.cause?.code ?? err?.code;
  const msg = err?.cause?.message ?? err?.message ?? "";
  if ((code === "42501" || code === "22023" || code === "55P03") && /[ぁ-んァ-ヶ一-龠]/.test(msg)) return msg;
  return "書き出しを依頼できませんでした";
}

/**
 * 書き出しを依頼する：DB に依頼を作り、サーバーに送る。サーバーが受け付けたら「書き出し中」、断られたら「失敗」にする。
 * サーバーが混んでいる（429）ときは「待ち」のまま順番待ちにし、retryDueRenders があとで依頼し直す。
 * version は承認済みの今の版（中身は DB の版そのもの。AI は使わない）
 */
export async function startRender(
  deps: StartDeps,
  version: { versionId: string; deck: SlideDeck; lessonId: string; contentHash: string },
): Promise<StartResult> {
  let job: RequestedJob;
  try {
    job = await deps.store.request(version.versionId, voiceLabel(), deps.config.timeoutMinutes, version.contentHash);
  } catch (e) {
    return { ok: false, error: dbMessage(e) };
  }
  const body: RenderRequest = {
    contract_version: RENDER_CONTRACT_VERSION,
    jobId: job.jobId,
    tenantId: job.tenantId,
    courseVersionId: version.versionId,
    contentHash: job.contentHash,
    lesson: buildRenderLesson(version.deck, { lessonId: version.lessonId }),
    voice: RENDER_VOICE,
    output: { bucket: deps.bucket, key: job.outputKey },
    callbackUrl: deps.callbackUrl,
  };
  return record(deps, job.jobId, body, await dispatch(deps, body));
}

/**
 * 順番待ちの依頼を、時刻を過ぎたものから依頼し直す（定期実行 /api/cron/render-retry と、管理画面の読み直しから呼ぶ）。
 * 1回に最大 limit 件。取り出した依頼は lease のあいだ二重に送らない
 */
export async function retryDueRenders(
  deps: Pick<StartDeps, "store" | "config" | "fetch">,
  limit = 3,
): Promise<{ retried: number; accepted: number; deferred: number; failed: number }> {
  const out = { retried: 0, accepted: 0, deferred: 0, failed: 0 };
  const due = await deps.store.claimDue(limit, 120);
  for (const j of due) {
    out.retried++;
    if (!j.payload) {
      await deps.store.mark(j.jobId, "failed", "依頼し直す内容が見つかりませんでした");
      out.failed++;
      continue;
    }
    const r = await record(deps, j.jobId, j.payload, await dispatch(deps, j.payload));
    if (r.ok && r.status === "rendering") out.accepted++;
    else if (r.ok && r.status === "queued") out.deferred++;
    else out.failed++;
  }
  return out;
}

export interface CallbackDeps {
  store: RenderStore;
  callbackSecret: string;
  /** R2 にある動画の大きさとメタデータ（なければ null） */
  headObject(key: string): Promise<{ size: number; metadata: Record<string, string> } | null>;
  /** R2 の動画を読んで SHA-256 を計算する（メタデータに sha256 がないとき） */
  hashObject(key: string): Promise<string | null>;
  sendMail(msg: MailMessage): Promise<unknown>;
  /** メールに入れる教材ライブラリの URL */
  libraryUrl: string;
  voiceCredit: string | null;
}

export interface CallbackResponse {
  status: number;
  body: { ok: boolean; applied?: boolean; error?: string };
}

const SHA = /^[0-9a-f]{64}$/;

/**
 * 完了の知らせを受け取る。署名を確かめ、R2 に動画があることを確かめてから記録する。
 * - 同じ jobId の2回目以降は記録しない（200・applied=false）
 * - 完了と言ってきても R2 に動画がない・大きさが違うときは、失敗として記録する
 */
export async function handleRenderCallback(raw: string, signature: string | null, deps: CallbackDeps): Promise<CallbackResponse> {
  if (!verifySignature(raw, signature, deps.callbackSecret)) return { status: 401, body: { ok: false, error: "署名が正しくありません" } };
  const cb = parseCallback(raw);
  if (!cb) return { status: 400, body: { ok: false, error: "本文の形が正しくありません" } };
  const target = await deps.store.target(cb.jobId);
  if (!target) return { status: 404, body: { ok: false, error: "依頼が見つかりません" } };
  if (target.status === "succeeded" || target.status === "failed") return { status: 200, body: { ok: true, applied: false } };

  let final: RenderCallback = cb;
  let sha256: string | null = null;
  if (cb.status === "succeeded") {
    const head = await deps.headObject(target.outputKey);
    if (!head) {
      final = { ...cb, status: "failed", error: "書き出した動画が保存先に見つかりません" };
    } else if (head.size !== cb.sizeBytes) {
      final = { ...cb, status: "failed", error: `書き出した動画の大きさが知らせと合いません（${head.size} / ${cb.sizeBytes} バイト）` };
    } else {
      const meta = head.metadata.sha256?.toLowerCase();
      sha256 = meta && SHA.test(meta) ? meta : await deps.hashObject(target.outputKey);
      if (!sha256) final = { ...cb, status: "failed", error: "書き出した動画を読めませんでした" };
    }
  }
  const r = await deps.store.finish(cb.jobId, final, final.status === "succeeded" ? sha256 : null, deps.voiceCredit);
  if (r.applied && r.requesterEmail) {
    try {
      await deps.sendMail(
        renderDoneMail(r.requesterEmail, {
          name: r.requesterName,
          title: r.courseTitle,
          versionNo: r.versionNo,
          succeeded: final.status === "succeeded",
          error: final.error,
          url: deps.libraryUrl,
        }),
      );
    } catch (e) {
      // メールが送れなくても記録はそのまま（画面で状態が分かる）
      console.error("[render] 完了のメールを送れませんでした", e instanceof Error ? e.name : "unknown");
    }
  }
  return { status: 200, body: { ok: true, applied: r.applied } };
}
