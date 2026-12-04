import { MembersView } from "@/components/admin/members-view";
import { requireDalContext } from "@/lib/dal/context";
import { listMembers } from "@/lib/dal/members";

export default async function MembersPage() {
  const ctx = await requireDalContext();
  const { members, groupNames } = await listMembers(ctx);
  return <MembersView members={members} groupNames={groupNames} />;
}
