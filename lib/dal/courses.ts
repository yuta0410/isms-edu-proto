/**
 * 教材ライブラリ。RLS により、会社の管理者には標準教材・自社版・自社向けの監修教材だけ、
 * OEM には標準教材と担当パートナーの教材（各社版を含む）が返る。
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { StockCourse } from "@/constants/course-stock";
import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";

export async function listCourses(ctx: DalContext): Promise<StockCourse[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{
      id: string;
      title: string;
      estimated_minutes: number;
      slide_count: number;
      policy_tenant_id: string | null;
      distributed_to: string[] | null;
    }>(sql`
      select c.slug as id, c.title, c.estimated_minutes,
             (select count(*) from public.slides s where s.course_version_id = c.current_version_id)::int as slide_count,
             t.slug as policy_tenant_id,
             (select array_agg(distinct dt.slug order by dt.slug)
                from public.course_versions v
                join public.deliveries d on d.course_version_id = v.id and d.status in ('scheduled', 'active')
                join public.tenants dt on dt.id = d.tenant_id
               where v.course_id = c.id) as distributed_to
        from public.courses c
        left join public.tenants t on t.id = c.tenant_id
       where c.archived_at is null
       order by c.scope = 'tenant', c.title`),
  );
  return rows.map((r) => ({ ...r, distributed_to: r.distributed_to ?? [] }));
}
