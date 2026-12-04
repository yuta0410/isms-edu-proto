/**
 * 受講者名簿（会社の管理者用）。RLS により自社の受講者だけが返る。OEM には0件。
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { Member, MemberStatus } from "@/constants/members";
import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";

export async function listMembers(ctx: DalContext): Promise<{ members: Member[]; groupNames: string[] }> {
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
    const groups = await tx.execute<{ name: string }>(
      sql`select name from public.groups order by kind, name`,
    );
    return {
      members: rows.map((r) => ({
        ...r,
        email: r.email ?? "",
        department: r.department ?? "",
        groups: r.groups ?? [],
      })),
      groupNames: [...new Set(groups.rows.map((g) => g.name))],
    };
  });
}
