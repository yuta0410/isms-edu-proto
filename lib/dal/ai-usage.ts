/**
 * Claude API の使用量（呼び出しごとの記録と、期間ごとの集計）。0013_ai_api_calls.sql
 * - 記録：app.record_ai_call（会社・パートナー・操作した人は DB がログイン中の文脈から決める）
 * - 集計：app.ai_usage_by_tenant / app.ai_usage_breakdown（呼び出す人の権限で動き、RLS で見える行だけ。
 *   見えるのは OEM の自分のパートナーの分だけ。会社の管理者には何も見えない）
 */
import "server-only";

import { sql } from "drizzle-orm";

import { recordParams, type ApiCallRecord } from "@/lib/ai/usage";
import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";

export type AiFeature = "deck_generate" | "deck_customize" | "policy_extract" | "policy_transcribe" | "phishing_mail";

/** 呼び出しを記録する（失敗しても画面の操作は止めない。ログには種類だけ） */
export async function recordAiCalls(
  ctx: DalContext,
  feature: AiFeature,
  generationId: string | null,
  calls: ApiCallRecord[],
): Promise<void> {
  if (calls.length === 0) return;
  try {
    await withDbContext(ctx.db, async (tx) => {
      for (const c of calls) {
        const [attempt, requested, model, fallbacks, status, errorCode, input, output, cacheRead, cacheWrite, ms, usd] = recordParams(c);
        await tx.execute(sql`select app.record_ai_call(${feature}, ${generationId}::uuid, ${attempt}, ${requested}, ${model},
          ${fallbacks}, ${status}, ${errorCode}, ${input}, ${output}, ${cacheRead}, ${cacheWrite}, ${ms}, ${usd}::numeric)`);
      }
    });
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;
    console.error("[ai] API 使用量の記録に失敗", code ?? "unknown");
  }
}

export interface UsageTotals {
  calls: number;
  failedCalls: number;
  retries: number;
  fallbacks: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

export interface TenantUsageRow extends UsageTotals {
  /** null は「運営」 */
  tenantId: string | null;
  tenantSlug: string | null;
  tenantName: string;
  generations: number;
}

export interface UsageBreakdownRow extends Omit<UsageTotals, "failedCalls" | "retries" | "fallbacks"> {
  key: string;
}

export interface UsageBreakdown {
  feature: UsageBreakdownRow[];
  model: UsageBreakdownRow[];
  day: UsageBreakdownRow[];
}

const num = (v: unknown) => Number(v ?? 0) || 0;

/** 期間（from 以上 to 未満）の企業ごとの使用量。OEM だけ。運営の分は tenantId が null の1行 */
export async function getUsageByTenant(ctx: DalContext, from: Date, to: Date): Promise<TenantUsageRow[]> {
  if (!ctx.isOem) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<Record<string, unknown>>(
      sql`select * from app.ai_usage_by_tenant(${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz)`,
    ),
  );
  return rows
    .map((r) => ({
      tenantId: (r.tenant_id as string | null) ?? null,
      tenantSlug: (r.tenant_slug as string | null) ?? null,
      tenantName: (r.tenant_name as string | null) ?? "運営",
      generations: num(r.generations),
      calls: num(r.calls),
      failedCalls: num(r.failed_calls),
      retries: num(r.retries),
      fallbacks: num(r.fallbacks),
      inputTokens: num(r.input_tokens),
      outputTokens: num(r.output_tokens),
      cacheReadTokens: num(r.cache_read_tokens),
      cacheWriteTokens: num(r.cache_write_tokens),
      costUsd: num(r.cost_usd),
    }))
    .sort((a, b) => (a.tenantId === null ? 1 : b.tenantId === null ? -1 : b.costUsd - a.costUsd || a.tenantName.localeCompare(b.tenantName, "ja")));
}

/** 1社（null は運営）の機能別・モデル別・日別の内訳。OEM だけ */
export async function getUsageBreakdown(ctx: DalContext, tenantId: string | null, from: Date, to: Date): Promise<UsageBreakdown> {
  const out: UsageBreakdown = { feature: [], model: [], day: [] };
  if (!ctx.isOem) return out;
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<Record<string, unknown>>(
      sql`select * from app.ai_usage_breakdown(${tenantId}::uuid, ${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz)`,
    ),
  );
  for (const r of rows) {
    const dim = r.dimension as keyof UsageBreakdown;
    if (!(dim in out)) continue;
    out[dim].push({
      key: String(r.key),
      calls: num(r.calls),
      inputTokens: num(r.input_tokens),
      outputTokens: num(r.output_tokens),
      cacheReadTokens: num(r.cache_read_tokens),
      cacheWriteTokens: num(r.cache_write_tokens),
      costUsd: num(r.cost_usd),
    });
  }
  return out;
}

/** 期間中に記録されたモデル名（単価が設定されているかを画面で確かめるため）。OEM だけ */
export async function listUsedModels(ctx: DalContext, from: Date, to: Date): Promise<string[]> {
  if (!ctx.isOem) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ model: string }>(
      sql`select distinct model from public.ai_api_calls
           where created_at >= ${from.toISOString()}::timestamptz and created_at < ${to.toISOString()}::timestamptz`,
    ),
  );
  return rows.map((r) => r.model);
}
