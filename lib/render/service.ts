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
}

export interface StartDeps {
  store: RenderStore;
  config: RenderConfig;
  bucket: string;
  /** 完了の知らせを受ける URL（{アプリの URL}/api/render/callback） */
  callbackUrl: string;
  fetch: typeof fetch;
}

export type StartResult = { ok: true; jobId: string; status: "rendering" | "failed"; error?: string } | { ok: false; error: string };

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
  let error: string | null = null;
  try {
    const res = await deps.fetch(`${deps.config.workerUrl}/render`, {
      method: "POST",
      headers: { Authorization: `Bearer ${deps.config.workerSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status !== 202 && !res.ok) error = `書き出し用のサーバーが依頼を受け付けませんでした（HTTP ${res.status}）`;
  } catch (e) {
    error = `書き出し用のサーバーにつながりませんでした（${e instanceof Error ? e.name : "unknown"}）`;
  }
  await deps.store.mark(job.jobId, error ? "failed" : "rendering", error);
  // 送ったあとすぐに完了の知らせが届いていれば、mark は何もしない（完了・失敗がそのまま残る）
  if (error) return { ok: true, jobId: job.jobId, status: "failed", error };
  return { ok: true, jobId: job.jobId, status: "rendering" };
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
