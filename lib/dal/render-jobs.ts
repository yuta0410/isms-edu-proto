/**
 * 動画の書き出しの依頼（0017_render_jobs.sql）。流れは lib/render/service.ts、受け渡しの形は docs/render-contract.md。
 * - 依頼：app.request_render（会社の管理者・OEM。プランの「動画の生成」と同時に1本までは DB が確かめる）
 * - 完了の知らせ：/api/render/callback → app.render_job_finish（署名を確かめてから。文脈なし）
 */
import "server-only";

import { createHash } from "node:crypto";

import { sql } from "drizzle-orm";

import { appBaseUrl } from "@/lib/app-url";
import { withDbContext } from "@/lib/db";
import { deckSha256 } from "@/lib/deck-hash";
import { sendMail } from "@/lib/email/send";
import { RENDER_VOICE, renderConfig, type RenderCallback, type RenderRequest } from "@/lib/render/contract";
import { handleRenderCallback, retryDueRenders, startRender, type CallbackResponse, type RenderStore, type StartResult } from "@/lib/render/service";
import { getObject, headObject, r2Config } from "@/lib/storage/r2";

import type { DalContext } from "./context";
import { approveVersion, getVersion } from "./courses";

export type RenderStatus = "queued" | "rendering" | "succeeded" | "failed";

export interface RenderJobRow {
  jobId: string;
  versionId: string;
  status: RenderStatus;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  durationSec: number | null;
  renderSeconds: number | null;
  /** 順番待ち（サーバーが混んでいた）の回数。順番待ちでなければ null */
  attempt: number | null;
  /** 次に依頼し直す時刻（順番待ちのとき） */
  retryAt: string | null;
  /** 自分が依頼したか */
  mine: boolean;
}

/** 文脈なし（サーバーからの知らせ）で使う DB の操作。依頼だけはログイン中の管理者の文脈で行う */
function store(ctx: DalContext | null): RenderStore {
  return {
    async request(versionId, voice, timeoutMinutes, contentHash) {
      if (!ctx) throw new Error("ログインが必要です");
      const { rows } = await withDbContext(ctx.db, (tx) =>
        tx.execute<{ job_id: string; tenant_id: string | null; content_hash: string; output_key: string }>(
          sql`select * from app.request_render(${versionId}::uuid, ${voice}, ${timeoutMinutes}, ${contentHash})`,
        ),
      );
      const r = rows[0];
      return { jobId: r.job_id, tenantId: r.tenant_id, contentHash: r.content_hash, outputKey: r.output_key };
    },
    async mark(jobId, status, error) {
      const { rows } = await withDbContext({}, (tx) =>
        tx.execute<{ v: boolean }>(sql`select app.render_job_mark(${jobId}::uuid, ${status}, ${error}) as v`),
      );
      return rows[0]?.v === true;
    },
    async target(jobId) {
      const { rows } = await withDbContext({}, (tx) =>
        tx.execute<{ output_key: string; status: string }>(sql`select * from app.render_job_target(${jobId}::uuid)`),
      );
      return rows[0] ? { outputKey: rows[0].output_key, status: rows[0].status } : null;
    },
    async finish(jobId, cb: RenderCallback, sha256, voiceCredit) {
      const chapters = cb.chapters ? JSON.stringify(cb.chapters) : null;
      const { rows } = await withDbContext({}, (tx) =>
        tx.execute<{
          applied: boolean; status: string; requester_email: string | null; requester_name: string | null;
          course_title: string; version_no: number;
        }>(sql`select * from app.render_job_finish(${jobId}::uuid, ${cb.status}, ${cb.durationSec}::numeric,
                 ${cb.sizeBytes}::bigint, ${cb.renderSeconds}::numeric, ${chapters}::jsonb, ${cb.error}, ${sha256}, ${voiceCredit})`),
      );
      const r = rows[0];
      return {
        applied: r.applied, status: r.status, requesterEmail: r.requester_email, requesterName: r.requester_name,
        courseTitle: r.course_title, versionNo: r.version_no,
      };
    },
    async defer(jobId, retrySeconds, maxAttempts, payload) {
      const { rows } = await withDbContext({}, (tx) =>
        tx.execute<{ status: string; attempt: number; retry_at: Date | null }>(
          sql`select * from app.render_job_defer(${jobId}::uuid, ${retrySeconds}, ${maxAttempts}, ${JSON.stringify(payload)}::jsonb)`,
        ),
      );
      const r = rows[0];
      return { status: r.status, attempt: r.attempt, retryAt: r.retry_at ? new Date(r.retry_at).toISOString() : null };
    },
    async claimDue(limit, leaseSeconds) {
      const { rows } = await withDbContext({}, (tx) =>
        tx.execute<{ job_id: string; attempt: number; payload: RenderRequest | null }>(
          sql`select * from app.render_jobs_claim_due(${limit}, ${leaseSeconds})`,
        ),
      );
      return rows.map((r) => ({ jobId: r.job_id, attempt: r.attempt, payload: r.payload }));
    },
  };
}

/**
 * 順番待ちの依頼を、時刻を過ぎたものから依頼し直す（定期実行と管理画面の読み直しから）。
 * 失敗しても呼び出し元の画面は止めない（ログには種類だけ）
 */
export async function retryDueRenderJobs(limit = 3): Promise<{ retried: number; accepted: number; deferred: number; failed: number }> {
  const config = renderConfig();
  const none = { retried: 0, accepted: 0, deferred: 0, failed: 0 };
  if (!config) return none;
  try {
    return await retryDueRenders({ store: store(null), config, fetch }, limit);
  } catch (e) {
    console.error("[render] 順番待ちの依頼し直しに失敗", e instanceof Error ? e.name : "unknown");
    return none;
  }
}

/** 完了の知らせを受ける URL。RENDER_CALLBACK_URL があればそれ（Preview の保護を越えるときなど） */
export function renderCallbackUrl(): string {
  return process.env.RENDER_CALLBACK_URL?.trim() || `${appBaseUrl()}/api/render/callback`;
}

/** 書き出しを使える設定か（画面のボタンの表示用） */
export function renderAvailable(): boolean {
  return renderConfig() !== null && r2Config() !== null;
}

/** 承認済みの今の版から、動画の書き出しを依頼する（会社の管理者・OEM） */
export async function requestRender(ctx: DalContext, versionId: string): Promise<StartResult> {
  const config = renderConfig();
  const r2 = r2Config();
  if (!config || !r2) return { ok: false, error: "動画の書き出し用のサーバーが、まだ設定されていません（運営にお問い合わせください）" };
  const v = await getVersion(ctx, versionId);
  if (!v || v.status !== "approved") return { ok: false, error: "動画にできるのは、承認済みの今の版だけです" };
  const session = ctx.admin.session;
  const tenantSlug = session?.mode === "tenant" ? session.tenantId : "shared";
  return startRender(
    { store: store(ctx), config, bucket: r2.bucket, callbackUrl: renderCallbackUrl(), fetch },
    {
      versionId,
      deck: v.deck,
      lessonId: `${v.courseSlug}-v${v.versionNo}--${tenantSlug}`.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 100),
      contentHash: deckSha256(v.deck),
    },
  );
}

/**
 * 下書きを承認し、作るときに「動画」「スライドと動画」を選んでいた版（output_kind）なら、続けて動画の書き出しを依頼する
 * （AI は使わない）。会社の管理者は自社の動画、運営（OEM）が標準教材を承認したときは全社共通の動画になる。
 * 書き出しを依頼できなくても承認はそのまま（あとから教材ライブラリの「動画」で依頼できる）
 */
export async function approveAndRequestRender(
  ctx: DalContext,
  versionId: string,
): Promise<{ ok: boolean; error?: string; render?: StartResult }> {
  const before = await getVersion(ctx, versionId);
  const res = await approveVersion(ctx, versionId);
  if (!res.ok || !before || before.outputKind === "slides") return res;
  return { ok: true, render: await requestRender(ctx, versionId) };
}

/** サーバーからの完了の知らせ（route handler から。本文は読んだままの文字列） */
export async function receiveRenderCallback(raw: string, signature: string | null): Promise<CallbackResponse> {
  const config = renderConfig();
  if (!config) return { status: 503, body: { ok: false, error: "書き出しの設定がありません" } };
  return handleRenderCallback(raw, signature, {
    store: store(null),
    callbackSecret: config.callbackSecret,
    headObject: (key) => headObject(key),
    async hashObject(key) {
      const body = await getObject(key);
      return body ? createHash("sha256").update(body).digest("hex") : null;
    },
    sendMail: (msg) => sendMail(msg),
    libraryUrl: `${appBaseUrl()}/admin/courses`,
    voiceCredit: RENDER_VOICE.credit,
  });
}

/** 版の書き出しの依頼（新しい順・最大50件。RLS で自社の分、OEM は担当する会社と自分の分） */
export async function listRenderJobs(ctx: DalContext, versionId: string | null): Promise<RenderJobRow[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{
      job_id: string; course_version_id: string; requested_by: string | null; created_at: Date; status: RenderStatus;
      error: string | null; duration_sec: string | null; render_seconds: string | null; finished_at: Date | null;
      tenant_id: string | null; attempt: number | null; retry_at: Date | null;
    }>(sql`select * from app.render_jobs_list(${versionId}::uuid)`),
  );
  return rows
    // OEM の画面では、OEM 自身の依頼（共通の動画）だけを出す（会社の依頼は会社の画面で見る）
    .filter((r) => !ctx.isOem || r.tenant_id === null)
    .map((r) => ({
      jobId: r.job_id,
      versionId: r.course_version_id,
      status: r.status,
      error: r.error,
      createdAt: new Date(r.created_at).toISOString(),
      finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
      durationSec: r.duration_sec === null ? null : Number(r.duration_sec),
      renderSeconds: r.render_seconds === null ? null : Number(r.render_seconds),
      attempt: r.status === "queued" && r.attempt !== null ? Number(r.attempt) : null,
      retryAt: r.status === "queued" && r.retry_at ? new Date(r.retry_at).toISOString() : null,
      mine: r.requested_by === ctx.db.userId,
    }));
}

/** 書き出しの依頼が進んでいる版（一覧の「書き出し中」の表示） */
export async function listRenderingVersionIds(ctx: DalContext): Promise<string[]> {
  const jobs = await listRenderJobs(ctx, null);
  return [...new Set(jobs.filter((j) => j.status === "queued" || j.status === "rendering").map((j) => j.versionId))];
}

/** 期間の企業ごとの書き出しの回数と時間（OEM の API 使用量の画面）。tenantId が null は OEM・運営の分 */
export async function getRenderUsageByTenant(
  ctx: DalContext,
  from: Date,
  to: Date,
): Promise<{ tenantId: string | null; renders: number; failedRenders: number; renderSeconds: number }[]> {
  if (!ctx.isOem) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ tenant_id: string | null; renders: number; failed_renders: number; render_seconds: string }>(
      sql`select * from app.render_usage_by_tenant(${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz)`,
    ),
  );
  return rows.map((r) => ({
    tenantId: r.tenant_id,
    renders: Number(r.renders) || 0,
    failedRenders: Number(r.failed_renders) || 0,
    renderSeconds: Number(r.render_seconds) || 0,
  }));
}
