/**
 * 所属（memberships）が複数あるときに、どれで管理画面を使うかの優先順。
 * 管理画面の文脈（lib/session.ts）とログインの記録（lib/dal/audit.ts）で同じ順にする。
 */
import type { MembershipRole } from "@/lib/db/schema";

/** パートナー > 会社の管理者 > 閲覧のみ */
export const MEMBERSHIP_PRIORITY: MembershipRole[] = [
  "partner_owner",
  "partner_consultant",
  "tenant_owner",
  "tenant_admin",
  "tenant_viewer",
];

export function pickPrimaryMembership<T extends { role: MembershipRole }>(
  rows: T[],
): T | undefined {
  return rows
    .filter((r) => MEMBERSHIP_PRIORITY.includes(r.role))
    .sort(
      (a, b) =>
        MEMBERSHIP_PRIORITY.indexOf(a.role) -
        MEMBERSHIP_PRIORITY.indexOf(b.role),
    )[0];
}
