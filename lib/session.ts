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
import { memberships, partners, tenants, type MembershipRole } from "@/lib/db/schema";
import { isLoginBlocked } from "@/lib/dal/tenant-admin";
import { pickPrimaryMembership } from "@/lib/membership-priority";
import type { TenantProfile } from "@/constants/tenants";
import type { Session } from "@/lib/workspace";

export interface AdminContext {
  user: { id: string; name: string; email: string };
  /** 画面側のワークスペース。所属がなければ null（管理画面を使えない） */
  session: Session | null;
  role: MembershipRole | null;
  tenantDbId: string | null;
  partnerDbId: string | null;
  /** 所属する会社が停止中で使えない（0020） */
  suspended?: boolean;
}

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
  const m = pickPrimaryMembership(rows);
  if (!m) return { user, session: null, role: null, tenantDbId: null, partnerDbId: null };

  const isPartner = m.role.startsWith("partner_");
  // 見てよい会社の一覧（RLS：OEM は担当の会社、会社の管理者は自社だけ）
  // あわせて、画面の上部に出すパートナーの会社名・表示名を DB から読む
  const { visible, partnerRow } = await withDbContext(
    isPartner ? { userId: user.id, partnerId: m.partnerId } : { userId: user.id, tenantId: m.tenantId },
    async (tx) => {
      const rows = await tx
        .select({ dbId: tenants.id, id: tenants.slug, name: tenants.displayName, industry: tenants.industry })
        .from(tenants)
        .where(ne(tenants.status, "deleted"))
        .orderBy(tenants.displayName);
      // RLS で、OEM は自分のパートナー、会社の管理者は自社の属するパートナーの1行だけが見える
      const [p] = await tx.select({ name: partners.displayName, brand_name: partners.brandName }).from(partners).limit(1);
      return { visible: rows.map((r) => ({ ...r, industry: r.industry ?? "" })), partnerRow: p };
    },
  );
  const list: TenantProfile[] = visible.map(({ id, name, industry }) => ({ id, name, industry }));
  // 見えないことは RLS 上ないはずだが、念のため空の名前にする（デモの名前は出さない）
  const partner = partnerRow ?? { name: "", brand_name: "" };

  if (isPartner) {
    return { user, session: { mode: "oem", tenants: list, partner }, role: m.role, tenantDbId: null, partnerDbId: m.partnerId };
  }
  const t = visible.find((v) => v.dbId === m.tenantId);
  // 停止中の会社は RLS で見えない（0020 の app.active_tenant_id）。案内を分けるために停止中かを確かめる
  if (!t) return { user, session: null, role: null, tenantDbId: null, partnerDbId: null, suspended: await isLoginBlocked(user.id) };
  return {
    user,
    session: { mode: "tenant", tenantId: t.id, tenants: list, partner },
    role: m.role,
    tenantDbId: m.tenantId,
    partnerDbId: null,
  };
});
