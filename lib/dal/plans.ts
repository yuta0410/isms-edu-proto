/**
 * 契約プラン（0015_plans.sql）。使えるか・上限を超えていないかの最終的な確認は DB（関数・トリガー）が行い、
 * ここは画面の表示と、分かりやすい案内のための事前の確認に使う。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext, type DbTx } from "@/lib/db";
import { PLAN_FEATURES, type PlanFeature, type PlanFeatureState, type PlanSummary } from "@/lib/plans";

import type { DalContext } from "./context";

export interface MyPlanUsage extends PlanSummary {
  /** 今月使った回数（上限を持つ機能だけ） */
  used: Partial<Record<PlanFeature, number>>;
}

type Row = { plan_code: string; plan_name: string; feature: string; enabled: boolean; monthly_limit: number | null; used: number | null };

function toUsage(rows: Row[]): MyPlanUsage | null {
  if (rows.length === 0) return null;
  const features: PlanFeatureState[] = rows
    .filter((r) => (PLAN_FEATURES as readonly string[]).includes(r.feature))
    .map((r) => ({ feature: r.feature as PlanFeature, enabled: r.enabled, monthlyLimit: r.monthly_limit === null ? null : Number(r.monthly_limit) }));
  const used: MyPlanUsage["used"] = {};
  for (const r of rows) if (r.used !== null) used[r.feature as PlanFeature] = Number(r.used);
  return { code: rows[0].plan_code, name: rows[0].plan_name, features, used };
}

/** 会社のプランと今月の使用（会社として使っているときだけ。OEM は null） */
export async function getMyPlanUsageTx(tx: DbTx): Promise<MyPlanUsage | null> {
  const { rows } = await tx.execute<Row>(sql`select * from app.my_plan_usage()`);
  return toUsage(rows);
}

export async function getMyPlanUsage(ctx: DalContext): Promise<MyPlanUsage | null> {
  if (ctx.isOem) return null;
  return withDbContext(ctx.db, (tx) => getMyPlanUsageTx(tx));
}

/** 機能が使えないときの案内（使えるなら null） */
export function planDenied(plan: MyPlanUsage | null, feature: PlanFeature, label: string): string | null {
  if (!plan) return null;
  const f = plan.features.find((x) => x.feature === feature);
  return f?.enabled ? null : `ご契約のプラン（${plan.name}）では、${label}は使えません`;
}

/** パートナーの企業ごとのプラン（OEM の顧客・アカウント管理の表示用。RLS で担当の会社だけ） */
export async function listTenantPlans(ctx: DalContext): Promise<Record<string, PlanSummary>> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ slug: string; code: string; name: string; feature: string | null; enabled: boolean | null; monthly_limit: number | null }>(sql`
      select t.slug, p.code, p.name, f.feature, f.enabled, f.monthly_limit
        from public.tenants t
        join public.plans p on p.code = t.plan_code
        left join public.plan_features f on f.plan_code = p.code
       where t.status <> 'deleted'`),
  );
  const out: Record<string, PlanSummary> = {};
  for (const r of rows) {
    const s = (out[r.slug] ??= { code: r.code, name: r.name, features: [] });
    if (r.feature && (PLAN_FEATURES as readonly string[]).includes(r.feature)) {
      s.features.push({ feature: r.feature as PlanFeature, enabled: Boolean(r.enabled), monthlyLimit: r.monthly_limit === null ? null : Number(r.monthly_limit) });
    }
  }
  return out;
}
