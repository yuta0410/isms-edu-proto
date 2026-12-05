/**
 * 教材生成の履歴と月の上限（T09）。記録と上限の確認は DB の関数（0005_ai_generations.sql）が行う。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { aiConfig, partnerMonthlyLimit } from "@/lib/ai/config";
import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";
import { getMyPlanUsageTx } from "./plans";

export interface GenerationUsage {
  used: number;
  /** 月の上限（会社は契約プランの値、OEM・運営は AI_MONTHLY_LIMIT_PARTNER。null は上限なし） */
  limit: number | null;
  /** 契約プランの名前（会社だけ） */
  planName: string | null;
  companyName: string | null;
}

/**
 * 今月の生成回数と上限。DB の上限の確認（app.start_ai_generation・app.ai_generations_this_month）と同じ数え方：
 * 教材の生成（kind = 'deck'。新規の生成と自社規定の差し込み。作り直しを含めて1回）で、失敗したものは数えない。
 * 規定の読み取りは数えない。会社の上限は契約プラン（0015）の「教材の生成」の値
 */
export async function getGenerationUsage(ctx: DalContext): Promise<GenerationUsage> {
  return withDbContext(ctx.db, async (tx) => {
    if (!ctx.isOem) {
      const plan = await getMyPlanUsageTx(tx);
      const { rows } = await tx.execute<{ display_name: string }>(
        sql`select display_name from public.tenants where id = app.active_tenant_id()`,
      );
      const f = plan?.features.find((x) => x.feature === "deck_generate");
      return {
        used: plan?.used.deck_generate ?? 0,
        limit: f ? f.monthlyLimit : 0,
        planName: plan?.name ?? null,
        companyName: rows[0]?.display_name ?? null,
      };
    }
    const used = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from public.ai_generations
           where kind = 'deck' and status <> 'failed' and tenant_id is null
             and created_at >= (date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')`,
    );
    return { used: Number(used.rows[0]?.n ?? 0), limit: partnerMonthlyLimit(), planName: null, companyName: null };
  });
}

/** 生成を始める（契約プランの機能・上限、連続実行・同時実行の確認は DB の関数）。だめなら日本語の理由 */
export async function startGeneration(
  ctx: DalContext,
  keyword: string,
  model: string,
  feature: "deck_generate" | "deck_customize" = "deck_generate",
): Promise<{ ok: true; id: string; usage: GenerationUsage } | { ok: false; error: string; status: number }> {
  const usage = await getGenerationUsage(ctx);
  const { burst } = aiConfig();
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ id: string }>(
        sql`select app.start_ai_generation(${keyword}, ${model}, ${usage.limit ?? 0}, ${burst.count}, ${burst.minutes}, ${feature}) as id`,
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
