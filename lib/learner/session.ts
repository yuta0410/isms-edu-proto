/**
 * 受講者のログイン状態（Cookie → DB の app.resolve_learner_session()）。
 * 管理者のログイン（Better Auth）とは別の仕組みで、受講者は個別リンクからだけ入る。
 */
import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";

import { withDbContext, type DbContext } from "@/lib/db";

import { hashToken, isTokenShape, LEARNER_COOKIE } from "./tokens";

export interface LearnerContext {
  memberId: string;
  tenantId: string;
  partnerId: string;
  name: string;
  tenantName: string;
  /** RLS に渡す文脈（受講者本人） */
  db: DbContext;
}

export const getLearnerContext = cache(async (): Promise<LearnerContext | null> => {
  const raw = (await cookies()).get(LEARNER_COOKIE)?.value;
  if (!isTokenShape(raw)) return null;
  const { rows } = await withDbContext({}, (tx) =>
    tx.execute<{ member_id: string; tenant_id: string; partner_id: string }>(
      sql`select member_id, tenant_id, partner_id from app.resolve_learner_session(${hashToken(raw)})`,
    ),
  );
  const s = rows[0];
  if (!s) return null;
  const db = { memberId: s.member_id, tenantId: s.tenant_id };
  const profile = await withDbContext(db, (tx) =>
    tx.execute<{ name: string; tenant_name: string }>(sql`
      select m.name, t.display_name as tenant_name
        from public.members m join public.tenants t on t.id = m.tenant_id`),
  );
  const p = profile.rows[0];
  if (!p) return null;
  return {
    memberId: s.member_id,
    tenantId: s.tenant_id,
    partnerId: s.partner_id,
    name: p.name,
    tenantName: p.tenant_name,
    db,
  };
});

/** ログインしていなければ受講者の入口へ */
export async function requireLearner(): Promise<LearnerContext> {
  const ctx = await getLearnerContext();
  if (!ctx) redirect("/learn/login");
  return ctx;
}
