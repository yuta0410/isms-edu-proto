/**
 * 受講者本人のデータ。RLS により、本人の受講記録・本人に配信された教材だけが見える。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext } from "@/lib/db";
import type { LearnerContext } from "@/lib/learner/session";
import type { Course, Slide, SlideLayout } from "@/lib/types";

export interface MyEnrollment {
  delivery_id: string;
  title: string;
  due_on: string; // YYYY-MM-DD
  estimated_minutes: number;
  status: "not_started" | "in_progress" | "completed";
  completed_at: string | null;
}

export async function listMyEnrollments(ctx: LearnerContext): Promise<MyEnrollment[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<MyEnrollment & Record<string, unknown>>(sql`
      select d.id as delivery_id, d.title, to_char(d.due_on, 'YYYY-MM-DD') as due_on,
             c.estimated_minutes, e.status,
             to_char(e.completed_at at time zone 'Asia/Tokyo', 'YYYY-MM-DD') as completed_at
        from public.enrollments e
        join public.deliveries d on d.id = e.delivery_id
        join public.course_versions v on v.id = d.course_version_id
        join public.courses c on c.id = v.course_id
       where d.status in ('active', 'closed')
       order by (e.status = 'completed'), d.due_on, d.title`),
  );
  return rows;
}

const LAYOUTS: SlideLayout[] = ["bullets", "flow", "compare"];

function toStrings(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;
}

/** 配信1件分の教材（スライド・テスト）。本人が対象でなければ null */
export async function getMyCourse(
  ctx: LearnerContext,
  deliveryId: string,
): Promise<{ course: Course; status: MyEnrollment["status"] } | null> {
  return withDbContext(ctx.db, async (tx) => {
    const head = await tx.execute<{
      version_id: string; slug: string; title: string; description: string; keyword: string;
      estimated_minutes: number; status: MyEnrollment["status"];
    }>(sql`
      select v.id as version_id, c.slug, d.title, c.description, c.keyword, c.estimated_minutes, e.status
        from public.deliveries d
        join public.enrollments e on e.delivery_id = d.id
        join public.course_versions v on v.id = d.course_version_id
        join public.courses c on c.id = v.course_id
       where d.id = ${deliveryId} and d.status in ('active', 'closed')`);
    const h = head.rows[0];
    if (!h) return null;
    const slides = await tx.execute<{ title: string; bullets: string[]; narration: string; layout: string | null; visual: unknown; emphasis: unknown }>(
      sql`select title, bullets, narration, layout, visual, emphasis from public.slides
           where course_version_id = ${h.version_id} order by position`,
    );
    const quizzes = await tx.execute<{ question: string; options: string[]; answer_index: number; explanation: string | null }>(
      sql`select question, options, answer_index, explanation from public.quizzes
           where course_version_id = ${h.version_id} order by position`,
    );
    const course: Course = {
      id: h.slug,
      title: h.title,
      description: h.description,
      estimated_minutes: h.estimated_minutes,
      keyword: h.keyword,
      slides: slides.rows.map((s): Slide => ({
        title: s.title,
        bullets: s.bullets,
        narration: s.narration,
        layout: LAYOUTS.includes(s.layout as SlideLayout) ? (s.layout as SlideLayout) : undefined,
        visual:
          typeof s.visual === "string"
            ? s.visual
            : typeof (s.visual as { key?: unknown } | null)?.key === "string"
              ? (s.visual as { key: string }).key
              : undefined,
        emphasis: toStrings(s.emphasis),
      })),
      quiz: quizzes.rows.map((q) => ({
        question: q.question,
        options: q.options,
        answer_index: q.answer_index,
        explanation: q.explanation ?? undefined,
      })),
    };
    return { course, status: h.status };
  });
}
