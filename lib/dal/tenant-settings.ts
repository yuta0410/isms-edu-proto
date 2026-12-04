/**
 * 会社の設定（T11：確認テストの合格基準）。変更できるのは自社の管理者だけ（RLS の tenants_update と、
 * 契約に関わる列を守るトリガー tenants_guard）。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext } from "@/lib/db";
import { DEFAULT_PASS_RATE, PASS_RATE_CHOICES } from "@/lib/deck-rules";

import type { DalContext } from "./context";

/** 自社の合格基準（正答率 %）。OEM は null */
export async function getPassRate(ctx: DalContext): Promise<number | null> {
  if (ctx.isOem || !ctx.db.tenantId) return null;
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ pass_rate: number }>(sql`select pass_rate from public.tenants where id = app.active_tenant_id()`),
  );
  return rows[0] ? Number(rows[0].pass_rate) : DEFAULT_PASS_RATE;
}

/** 合格基準を変える（決まった値だけ）。これから受けるテストに使われ、修了済みの記録は変わらない */
export async function setPassRate(ctx: DalContext, rate: number): Promise<{ ok: true } | { ok: false; error: string }> {
  if (ctx.isOem || !ctx.db.tenantId) return { ok: false, error: "合格基準は各社の管理者が設定します" };
  if (!(PASS_RATE_CHOICES as readonly number[]).includes(rate)) return { ok: false, error: "選べない値です" };
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ id: string }>(
        sql`update public.tenants set pass_rate = ${rate}, updated_at = now() where id = app.active_tenant_id() returning id`,
      ),
    );
    return rows.length > 0 ? { ok: true } : { ok: false, error: "合格基準を変更する権限がありません" };
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;
    console.error("[settings] 合格基準の変更に失敗", code ?? "unknown");
    return { ok: false, error: "合格基準を変更できませんでした" };
  }
}
