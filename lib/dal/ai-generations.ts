/**
 * 教材生成の履歴と月の上限（T09）。記録と上限の確認は DB の関数（0005_ai_generations.sql）が行う。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { aiConfig, monthlyLimitFor } from "@/lib/ai/config";
import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";

export interface GenerationUsage {
  used: number;
  limit: number;
  /** モニター期間中（プランに関係なく上限が決まる） */
  trial: boolean;
  companyName: string | null;
}

/**
 * 今月の生成回数と上限。DB の上限の確認（app.ai_generations_this_month）と同じ数え方：
 * 教材の生成（kind = 'deck'。作り直しを含めて1回）で、失敗したものは数えない。規定の読み取りは数えない
 */
export async function getGenerationUsage(ctx: DalContext): Promise<GenerationUsage> {
  return withDbContext(ctx.db, async (tx) => {
    const t = ctx.isOem
      ? null
      : (
          await tx.execute<{ plan_code: string; status: string; display_name: string }>(
            sql`select plan_code, status, display_name from public.tenants where id = app.active_tenant_id()`,
          )
        ).rows[0] ?? null;
    const used = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from public.ai_generations
           where kind = 'deck' and status <> 'failed'
             and created_at >= (date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')
             and ${ctx.isOem ? sql`tenant_id is null` : sql`tenant_id = app.active_tenant_id()`}`,
    );
    return {
      used: Number(used.rows[0]?.n ?? 0),
      limit: monthlyLimitFor(t),
      trial: t?.status === "trial",
      companyName: t?.display_name ?? null,
    };
  });
}

/** 生成を始める（上限・連続実行・同時実行の確認）。だめなら日本語の理由 */
export async function startGeneration(
  ctx: DalContext,
  keyword: string,
  model: string,
): Promise<{ ok: true; id: string; usage: GenerationUsage } | { ok: false; error: string; status: number }> {
  const usage = await getGenerationUsage(ctx);
  const { burst } = aiConfig();
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ id: string }>(
        sql`select app.start_ai_generation(${keyword}, ${model}, ${usage.limit}, ${burst.count}, ${burst.minutes}) as id`,
      ),
    );
    return { ok: true, id: rows[0].id, usage };
  } catch (e) {
    const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
    const code = err?.cause?.code ?? err?.code;
    const message = err?.cause?.message ?? err?.message;
    if (code === "P0001" && message) return { ok: false, error: message, status: 429 };
    if (code === "42501" && message) return { ok: false, error: message, status: 403 };
    console.error("[ai] 生成の開始に失敗", code ?? "unknown");
    return { ok: false, error: "生成を始められませんでした", status: 500 };
  }
}

export async function finishGeneration(
  ctx: DalContext,
  id: string,
  r: { status: "succeeded" | "failed" | "invalid_output"; model: string; attempts: number; inputTokens: number; outputTokens: number; durationMs: number; error: string | null },
): Promise<void> {
  try {
    await withDbContext(ctx.db, (tx) =>
      tx.execute(sql`select app.finish_ai_generation(${id}, ${r.status}, ${r.model}, ${r.attempts},
                     ${r.inputTokens}, ${r.outputTokens}, ${Math.round(r.durationMs)}, ${r.error})`),
    );
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;
    console.error("[ai] 生成結果の記録に失敗", code ?? "unknown");
  }
}

/** 規定の抽出・本文の書き起こしの使用量を記録する（T14。教材生成の月の回数には数えない） */
export async function recordAiUsage(
  ctx: DalContext,
  r: {
    kind: "policy_extract" | "policy_transcribe";
    policyId: string;
    label: string;
    model: string;
    status: "succeeded" | "failed";
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
    error: string | null;
  },
): Promise<void> {
  try {
    await withDbContext(ctx.db, (tx) =>
      tx.execute(sql`select app.record_ai_usage(${r.kind}, ${r.policyId}, ${r.label}, ${r.model}, ${r.status},
                     ${r.inputTokens}, ${r.outputTokens}, ${Math.round(r.durationMs)}, ${r.error})`),
    );
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;
    console.error("[ai] 使用量の記録に失敗", code ?? "unknown");
  }
}

/** 生成結果から作った教材の版を、生成履歴に書き込む（1回だけ） */
export async function linkGeneration(ctx: DalContext, generationId: string, versionId: string): Promise<boolean> {
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ ok: boolean }>(sql`select app.link_ai_generation(${generationId}, ${versionId}) as ok`),
    );
    return rows[0]?.ok === true;
  } catch {
    return false;
  }
}
