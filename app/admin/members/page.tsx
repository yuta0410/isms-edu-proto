import { MembersView } from "@/components/admin/members-view";
import { TenantOnly } from "@/components/tenant-only";
import { requireDalContext } from "@/lib/dal/context";
import { listMembers } from "@/lib/dal/members";

export default async function MembersPage() {
  const ctx = await requireDalContext();
  const { members, groups } = await listMembers(ctx);
  return (
    <TenantOnly message="受講者の名簿は各社の管理者が管理します。">
      <MembersView members={members} groups={groups} />
    </TenantOnly>
  );
}
