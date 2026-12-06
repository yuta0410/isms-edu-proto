/**
 * 受講状況（ダッシュボード）。
 * - 会社の管理者：受講者ごとの受講記録（自社の行だけが RLS で返る）
 * - OEM：配信ごとの集計だけ（app.partner_delivery_summary()）。受講者個人の行は見えない
 */
import "server-only";

import { eq, sql } from "drizzle-orm";

import type { Enrollment } from "@/constants/enrollments";
import { withDbContext } from "@/lib/db";
import { courses, courseVersions, deliveries, enrollments, members, tenants } from "@/lib/db/schema";

import { formatJst } from "@/lib/format-jst";

import type { DalContext } from "./context";

/** 配信ごとの集計（会社・教材の単位で足し合わせられる形） */
export interface DeliverySummary {
  delivery_id: string;
  corp: string; // 会社の slug
  corp_name: string;
  course_id: string; // 教材の slug
  title: string;
  due_on: string;
  total: number;
  completed: number;
  avg_score: number | null;
}

/** 自社の受講記録（会社の管理者用） */
export async function listTenantEnrollments(ctx: DalContext): Promise<Enrollment[]> {
  const rows = await withDbContext(ctx.db, (tx) =>
    tx
      .select({
        id: enrollments.id,
        corp: tenants.slug,
        employee_name: members.name,
        course_id: courses.slug,
        status: enrollments.status,
        completed_at: enrollments.completedAt,
        score_rate: enrollments.scoreRate,
      })
      .from(enrollments)
      .innerJoin(members, eq(members.id, enrollments.memberId))
      .innerJoin(deliveries, eq(deliveries.id, enrollments.deliveryId))
      .innerJoin(courseVersions, eq(courseVersions.id, deliveries.courseVersionId))
      .innerJoin(courses, eq(courses.id, courseVersions.courseId))
      .innerJoin(tenants, eq(tenants.id, enrollments.tenantId))
      .orderBy(courses.slug, members.name),
  );
  return rows.map((r) => ({ ...r, completed_at: formatJst(r.completed_at) }));
}

/** 配信ごとの集計。OEM は集計関数、会社の管理者は自社の受講記録から作る */
export async function listDeliverySummaries(ctx: DalContext): Promise<DeliverySummary[]> {
  return withDbContext(ctx.db, async (tx) => {
    const meta = await tx
      .select({
        delivery_id: deliveries.id,
        corp: tenants.slug,
        corp_name: tenants.displayName,
        course_id: courses.slug,
      })
      .from(deliveries)
      .innerJoin(courseVersions, eq(courseVersions.id, deliveries.courseVersionId))
      .innerJoin(courses, eq(courses.id, courseVersions.courseId))
      .innerJoin(tenants, eq(tenants.id, deliveries.tenantId));
    const byId = new Map(meta.map((m) => [m.delivery_id, m]));

    const result = ctx.isOem
      ? await tx.execute<{
          delivery_id: string;
          title: string;
          due_on: string;
          target_count: number;
          completed_count: number;
          avg_score: number | null;
        }>(sql`select delivery_id, title, due_on::text, target_count, completed_count, avg_score
                 from app.partner_delivery_summary() order by due_on`)
      : await tx.execute<{
          delivery_id: string;
          title: string;
          due_on: string;
          target_count: number;
          completed_count: number;
          avg_score: number | null;
        }>(sql`select d.id as delivery_id, d.title, d.due_on::text,
                      count(e.id)::int as target_count,
                      (count(e.id) filter (where e.status = 'completed'))::int as completed_count,
                      round(avg(e.score_rate) filter (where e.status = 'completed'))::int as avg_score
                 from public.deliveries d left join public.enrollments e on e.delivery_id = d.id
                group by d.id order by d.due_on`);

    return result.rows.flatMap((r) => {
      const m = byId.get(r.delivery_id);
      if (!m) return [];
      return [
        {
          delivery_id: r.delivery_id,
          corp: m.corp,
          corp_name: m.corp_name,
          course_id: m.course_id,
          title: r.title,
          due_on: r.due_on,
          total: r.target_count,
          completed: r.completed_count,
          avg_score: r.avg_score,
        },
      ];
    });
  });
}
