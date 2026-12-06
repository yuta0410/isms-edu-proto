/**
 * ホームの集計（T16）。すべて DB から計算する。
 * - 会社の管理者：自社の受講記録・回答の記録から（RLS で自社の行だけ）
 * - OEM：app.partner_category_summary()（会社×カテゴリの集計だけ。回答した受講者が5人以上の分野）
 * カテゴリ別の不正解率は、各受講の初回の回答で数える（再受験は正解を知った後の回答になるため）。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext } from "@/lib/db";
import { QUIZ_CATEGORIES } from "@/lib/deck-rules";
import {
  type CategoryStat,
  type CategorySuggestion,
  type DueDelivery,
  MIN_ANSWERS,
  type OemCategoryStat,
  rateOf,
  type TenantInsights,
  WEAK_RATE,
} from "@/lib/insight-types";
import type { QuizCategory } from "@/lib/types";

import type { DalContext } from "./context";

const CATEGORY_KEYS = new Set<string>(QUIZ_CATEGORIES.map((c) => c.key));
/** 期限が何日以内の配信を「今月やること」に出すか */
const DUE_WITHIN_DAYS = 14;

type CatRow = {
  category: string;
  answered: number;
  incorrect: number;
  learners: number;
};

function toStats(rows: CatRow[]): CategoryStat[] {
  return rows
    .filter((r) => CATEGORY_KEYS.has(r.category))
    .map((r) => ({
      category: r.category as QuizCategory,
      answered: r.answered,
      incorrect: r.incorrect,
      learners: r.learners,
      incorrectRate: rateOf(r.incorrect, r.answered),
    }))
    .sort(
      (a, b) => b.incorrectRate - a.incorrectRate || b.answered - a.answered,
    );
}

export async function getTenantInsights(
  ctx: DalContext,
): Promise<TenantInsights> {
  if (ctx.isOem || !ctx.db.tenantId)
    return { categories: [], suggestions: [], due: [] };
  return withDbContext(ctx.db, async (tx) => {
    // カテゴリは回答の記録にあればそれを、なければ問題の番号から問題の表のカテゴリを使う
    const { rows: catRows } = await tx.execute<CatRow>(sql`
      with answers as (
        select e.member_id, (le.payload ->> 'correct')::boolean as correct,
               coalesce(le.payload ->> 'category', q.category) as category
          from public.learning_events le
          join public.enrollments e on e.id = le.enrollment_id
          join public.deliveries d on d.id = e.delivery_id
          left join public.quizzes q
            on q.course_version_id = d.course_version_id
           and q.position = (coalesce(le.payload ->> 'question', le.payload ->> 'quiz_position'))::integer
         where le.event_type = 'quiz_answer' and coalesce(le.payload ->> 'attempt', '1') = '1'
      )
      select category, count(*)::int as answered,
             (count(*) filter (where correct is false))::int as incorrect,
             count(distinct member_id)::int as learners
        from answers where category is not null group by category`);
    const categories = toStats(catRows);

    // 弱点の分野（回答が十分にあり、不正解率が高いもの。多くて3つ）に関係する標準教材
    const weak = categories
      .filter((c) => c.answered >= MIN_ANSWERS && c.incorrectRate >= WEAK_RATE)
      .slice(0, 3);
    let suggestions: CategorySuggestion[] = [];
    if (weak.length > 0) {
      const { rows } = await tx.execute<{
        category: string;
        slug: string;
        title: string;
        minutes: number;
        questions: number;
        supervision: string;
        last_delivered: string | null;
        approved: boolean;
      }>(sql`
        select q.category, c.slug, c.title, c.estimated_minutes as minutes, count(*)::int as questions, v.supervision,
               (select to_char(max(d.distributed_at) at time zone 'Asia/Tokyo', 'YYYY-MM-DD')
                  from public.deliveries d join public.course_versions dv on dv.id = d.course_version_id
                 where dv.course_id = c.id and d.status <> 'cancelled') as last_delivered,
               exists (select 1 from public.tenant_course_approvals a
                        where a.tenant_id = app.active_tenant_id() and a.course_version_id = v.id) as approved
          from public.courses c
          join public.course_versions v on v.id = c.current_version_id and v.status = 'approved'
          join public.quizzes q on q.course_version_id = v.id
         where c.scope = 'standard' and c.archived_at is null and c.withdrawn_at is null
           and q.category in (select jsonb_array_elements_text(${JSON.stringify(weak.map((w) => w.category))}::jsonb))
         group by q.category, c.id, c.slug, c.title, c.estimated_minutes, v.supervision, v.id`);
      suggestions = weak.map((w) => ({
        category: w.category,
        incorrectRate: w.incorrectRate,
        courses: rows
          .filter((r) => r.category === w.category)
          // その分野の問題が多い教材を先に。同じなら、しばらく配信していないものを先に
          .sort(
            (a, b) =>
              b.questions - a.questions ||
              (a.last_delivered ?? "").localeCompare(b.last_delivered ?? ""),
          )
          .slice(0, 2)
          .map((r) => ({
            slug: r.slug,
            title: r.title,
            minutes: r.minutes,
            questions: r.questions,
            supervised: r.supervision === "supervised",
            lastDeliveredOn: r.last_delivered,
            approved: r.approved,
          })),
      }));
    }

    // 今月やること：期限が近い（14日以内）か過ぎていて、未完了の受講者がいる配信
    const { rows: dueRows } = await tx.execute<{
      delivery_id: string;
      title: string;
      due_on: string;
      days_left: number;
      total: number;
      completed: number;
    }>(sql`
      select d.id as delivery_id, d.title, d.due_on::text,
             (d.due_on - (now() at time zone 'Asia/Tokyo')::date)::int as days_left,
             count(e.id)::int as total,
             (count(e.id) filter (where e.status = 'completed'))::int as completed
        from public.deliveries d
        join public.enrollments e on e.delivery_id = d.id
       where d.status in ('scheduled', 'active')
         and d.due_on <= (now() at time zone 'Asia/Tokyo')::date + ${DUE_WITHIN_DAYS}::integer
       group by d.id, d.title, d.due_on
      having count(e.id) filter (where e.status <> 'completed') > 0
       order by d.due_on`);
    const due: DueDelivery[] = dueRows.map((r) => ({
      deliveryId: r.delivery_id,
      title: r.title,
      dueOn: r.due_on,
      daysLeft: r.days_left,
      total: r.total,
      completed: r.completed,
      pending: r.total - r.completed,
    }));
    return { categories, suggestions, due };
  });
}

/** OEM 向け：会社×カテゴリの集計（個人の行は使わない） */
export async function getOemCategoryStats(
  ctx: DalContext,
): Promise<OemCategoryStat[]> {
  if (!ctx.isOem) return [];
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<CatRow & { corp: string }>(sql`
      select t.slug as corp, s.category, s.answered, s.incorrect, s.learners
        from app.partner_category_summary() s join public.tenants t on t.id = s.tenant_id`);
    const byCorp = new Map<string, (CatRow & { corp: string })[]>();
    for (const r of rows)
      byCorp.set(r.corp, [...(byCorp.get(r.corp) ?? []), r]);
    return [...byCorp.entries()].flatMap(([corp, list]) =>
      toStats(list).map((s) => ({ ...s, corp })),
    );
  });
}
