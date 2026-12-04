-- T16：確認テストのカテゴリ別の集計（弱点分析）
-- OEM は受講者個人の記録（learning_events）を見られないので、会社×カテゴリの集計だけを返す関数を用意する。
-- 数えるのは各受講の「初回の回答」（attempt = 1。再受験では正解を知った後の回答になるため）。
-- カテゴリは回答の記録（payload.category、T11 以降）にあればそれを、なければ問題の番号から問題の表のカテゴリを使う。
-- 回答した受講者が 5 人未満のカテゴリは返さない（少人数だと個人の正誤が推測できるため）。
create function app.partner_category_summary()
returns table (tenant_id uuid, category text, answered integer, incorrect integer, learners integer)
language sql stable security definer set search_path = ''
as $$
  with answers as (
    select le.tenant_id, e.member_id,
           (le.payload ->> 'correct')::boolean as correct,
           coalesce(le.payload ->> 'category', q.category) as category
      from public.learning_events le
      join public.enrollments e on e.id = le.enrollment_id
      join public.deliveries d on d.id = e.delivery_id
      left join public.quizzes q
        on q.course_version_id = d.course_version_id
       and q.position = (coalesce(le.payload ->> 'question', le.payload ->> 'quiz_position'))::integer
     where le.partner_id = app.active_partner_id()
       and le.event_type = 'quiz_answer'
       and coalesce(le.payload ->> 'attempt', '1') = '1'
  )
  select a.tenant_id, a.category,
         count(*)::int,
         (count(*) filter (where a.correct is false))::int,
         count(distinct a.member_id)::int
    from answers a
   where a.category is not null
   group by a.tenant_id, a.category
  having count(distinct a.member_id) >= 5
$$;
--> statement-breakpoint
revoke execute on function app.partner_category_summary() from public;
--> statement-breakpoint
grant execute on function app.partner_category_summary() to app_user;
