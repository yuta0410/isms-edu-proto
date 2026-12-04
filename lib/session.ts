/**
 * サーバー側のログイン状態。Better Auth のセッションから利用者を取り出し、
 * DB の memberships（所属）で「どの会社／パートナーとして使うか」を決める。
 *
 * 所属は app_user（RLS を無視できないロール）で読む。memberships は本人の行だけ、
 * tenants は有効な所属のある会社だけが見える（db/migrations/0001_rls_policies.sql）。
 */
import "server-only";

import { and, eq, ne } from "drizzle-orm";
import { cache } from "react";
import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { withDbContext } from "@/lib/db";
import { memberships, tenants, type MembershipRole } from "@/lib/db/schema";
import type { TenantProfile } from "@/constants/tenants";
import type { Session } from "@/lib/workspace";

export interface AdminContext {
  user: { id: string; name: string; email: string };
  /** 画面側のワークスペース。所属がなければ null（管理画面を使えない） */
  session: Session | null;
  role: MembershipRole | null;
  tenantDbId: string | null;
  partnerDbId: string | null;
}

/** 所属が複数あるときの優先順（パートナー > 会社の管理者 > 閲覧のみ） */
const PRIORITY: MembershipRole[] = [
  "partner_owner",
  "partner_consultant",
  "tenant_owner",
  "tenant_admin",
  "tenant_viewer",
];

/** 1リクエストの中では1回だけ調べる（layout とページの両方から呼ばれるため） */
export const getAdminContext = cache(async (): Promise<AdminContext | null> => {
  const result = await auth.api.getSession({ headers: await headers() });
  if (!result) return null;
  const user = { id: result.user.id, name: result.user.name, email: result.user.email };

  const rows = await withDbContext({ userId: user.id }, (tx) =>
    tx
      .select({ role: memberships.role, tenantId: memberships.tenantId, partnerId: memberships.partnerId })
      .from(memberships)
      .where(and(eq(memberships.userId, user.id), eq(memberships.status, "active"))),
  );
  const m = rows
    .filter((r) => PRIORITY.includes(r.role))
    .sort((a, b) => PRIORITY.indexOf(a.role) - PRIORITY.indexOf(b.role))[0];
  if (!m) return { user, session: null, role: null, tenantDbId: null, partnerDbId: null };

  const isPartner = m.role.startsWith("partner_");
  // 見てよい会社の一覧（RLS：OEM は担当の会社、会社の管理者は自社だけ）
  const visible: (TenantProfile & { dbId: string })[] = await withDbContext(
    isPartner ? { userId: user.id, partnerId: m.partnerId } : { userId: user.id, tenantId: m.tenantId },
    (tx) =>
      tx
        .select({ dbId: tenants.id, id: tenants.slug, name: tenants.displayName, industry: tenants.industry })
        .from(tenants)
        .where(ne(tenants.status, "deleted"))
        .orderBy(tenants.displayName),
  ).then((rows) => rows.map((r) => ({ ...r, industry: r.industry ?? "" })));
  const list = visible.map(({ id, name, industry }) => ({ id, name, industry }));

  if (isPartner) {
    return { user, session: { mode: "oem", tenants: list }, role: m.role, tenantDbId: null, partnerDbId: m.partnerId };
  }
  const t = visible.find((v) => v.dbId === m.tenantId);
  if (!t) return { user, session: null, role: null, tenantDbId: null, partnerDbId: null };
  return {
    user,
    session: { mode: "tenant", tenantId: t.id, tenants: list },
    role: m.role,
    tenantDbId: m.tenantId,
    partnerDbId: null,
  };
});
