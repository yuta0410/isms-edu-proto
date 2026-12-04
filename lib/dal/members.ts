/**
 * 受講者名簿（会社の管理者用）。RLS により自社の受講者だけが返る。OEM には0件。
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { Member, MemberStatus } from "@/constants/members";
import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";

export interface GroupInfo {
  id: string;
  name: string;
  kind: "all" | "custom";
  member_count: number;
  /** 配信の対象になっているか（なっていれば削除できない） */
  in_use: boolean;
}

export async function listMembers(ctx: DalContext): Promise<{ members: Member[]; groups: GroupInfo[] }> {
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{
      id: string;
      corp: string;
      name: string;
      email: string | null;
      department: string | null;
      groups: string[] | null;
      status: MemberStatus;
      last_access: string | null;
    }>(sql`
      select m.id, t.slug as corp, m.name, m.email, m.department, m.status,
             to_char(m.last_access_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD') as last_access,
             (select array_agg(g.name order by g.kind, g.name)
                from public.group_members gm join public.groups g on g.id = gm.group_id
               where gm.member_id = m.id) as groups
        from public.members m join public.tenants t on t.id = m.tenant_id
       order by m.status = 'inactive', m.name`);
    const groups = await tx.execute<GroupInfo & Record<string, unknown>>(sql`
      select g.id, g.name, g.kind,
             (select count(*) from public.group_members gm join public.members m on m.id = gm.member_id
               where gm.group_id = g.id and m.status <> 'inactive')::int as member_count,
             exists (select 1 from public.delivery_targets t where t.group_id = g.id) as in_use
        from public.groups g order by g.kind, g.name`);
    return {
      members: rows.map((r) => ({
        ...r,
        email: r.email ?? "",
        department: r.department ?? "",
        groups: r.groups ?? [],
      })),
      groups: groups.rows,
    };
  });
}
