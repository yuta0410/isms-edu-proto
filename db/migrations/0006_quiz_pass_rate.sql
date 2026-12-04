-- T11：確認テストの合格基準を会社ごとに（tenants.pass_rate、既定80%）。問題のカテゴリ（10種）。
-- 再受験で正解を覚えるだけで合格できないよう、不合格のときは正解を返さない（○×と、選んだ選択肢の解説だけ）。

-- 問題のカテゴリ（弱点分析 T16 で使う。lib/deck-rules.ts の QUIZ_CATEGORIES と同じ）
alter table public.quizzes add constraint quizzes_category_check check (category is null or category in (
  'password', 'phishing', 'removable_media', 'personal_info', 'telework',
  'sns', 'incident_report', 'physical', 'malware', 'cloud'));
--> statement-breakpoint

-- 会社の管理者が変えてよいのは自社の表示名・業種・人数・合格基準などで、契約に関わる列（プラン・状態・契約日など）は変えられない。
-- 契約の変更は OEM（パートナー）か運営（DB の所有者）だけ。T09 の生成回数の上限がプランと状態で決まるため
create function app.tenants_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if app.active_partner_id() is null and app.active_tenant_id() is not null
     and (new.id, new.partner_id, new.slug, new.plan_code, new.status, new.contract_started_on, new.contract_renewal_on)
         is distinct from
         (old.id, old.partner_id, old.slug, old.plan_code, old.status, old.contract_started_on, old.contract_renewal_on) then
    raise exception '契約に関わる項目（プラン・状態・契約日など）は変更できません' using errcode = '42501';
  end if;
  return new;
end
$$;
--> statement-breakpoint
create trigger tenants_guard before update on public.tenants
  for each row execute function app.tenants_guard();
--> statement-breakpoint

-- 採点（0004 の関数を置き換え。戻り値が変わるので作り直す）
drop function app.learner_submit_quiz(uuid, integer[]);
--> statement-breakpoint

-- テストの採点。全スライドを見ていなければ受け付けない。正答率が会社の合格基準（%）以上なら修了（1回目の修了日時を残す）。
-- 回答は「元の問題の順番」に並べた「元の選択肢の番号」（画面で並べ替えても、選択肢そのもので採点される）。
-- feedback は問題ごとの { correct, chosen_explanation } と、合格・修了済みのときだけ { answer_index, explanation, option_explanations }
create function app.learner_submit_quiz(p_delivery_id uuid, p_answers integer[])
returns table (correct_count integer, question_count integer, passed boolean, pass_rate integer,
               feedback jsonb, completed_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_member uuid := app.active_member_id();
  e record;
  q record;
  v_slides integer;
  v_viewed integer;
  v_total integer;
  v_correct integer := 0;
  v_rate integer;
  v_passed boolean;
  v_reveal boolean;
  v_ok boolean;
  v_answer integer;
  v_feedback jsonb := '[]'::jsonb;
  i integer := 0;
begin
  if v_member is null then
    raise exception '受講者として確認できません' using errcode = '42501';
  end if;
  select en.id, en.partner_id, en.tenant_id, en.status, en.attempt_count, d.course_version_id into e
    from public.enrollments en join public.deliveries d on d.id = en.delivery_id
   where en.member_id = v_member and en.delivery_id = p_delivery_id and d.status = 'active'
     for update of en;
  if not found then
    raise exception '受講できる配信ではありません' using errcode = '42501';
  end if;

  select count(*) into v_slides from public.slides s where s.course_version_id = e.course_version_id;
  select count(distinct le.slide_index) into v_viewed from public.learning_events le
   where le.enrollment_id = e.id and le.event_type = 'slide_view';
  if v_viewed < v_slides then
    raise exception 'すべてのスライドを見てからテストを受けてください' using errcode = 'P0001';
  end if;

  select count(*) into v_total from public.quizzes qq where qq.course_version_id = e.course_version_id;
  if cardinality(coalesce(p_answers, '{}')) <> v_total then
    raise exception '回答の数が問題の数と合いません' using errcode = '22023';
  end if;
  select t.pass_rate into v_rate from public.tenants t where t.id = e.tenant_id;
  v_rate := coalesce(v_rate, 80);

  for q in select qq.answer_index::integer as answer_index, qq.options, qq.explanation, qq.option_explanations, qq.category
             from public.quizzes qq where qq.course_version_id = e.course_version_id order by qq.position loop
    i := i + 1;
    v_answer := p_answers[i];
    v_ok := v_answer = q.answer_index;
    if v_ok then v_correct := v_correct + 1; end if;
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
    values (e.partner_id, e.tenant_id, e.id, 'quiz_answer',
            jsonb_build_object('question', i, 'answer', v_answer, 'correct', v_ok,
                               'category', q.category, 'attempt', e.attempt_count + 1));
    v_feedback := v_feedback || jsonb_build_array(jsonb_build_object(
      'correct', v_ok,
      'chosen_explanation', case when v_answer between 0 and cardinality(q.options) - 1
                                 then q.option_explanations[v_answer + 1] end,
      '_answer_index', q.answer_index, '_explanation', q.explanation,
      '_option_explanations', to_jsonb(q.option_explanations)));
  end loop;
  v_passed := v_total > 0 and v_correct * 100 >= v_rate * v_total;
  v_reveal := v_passed or e.status = 'completed';

  -- 正解と全体の解説は、合格・修了済みのときだけ返す
  select coalesce(jsonb_agg(case when v_reveal
           then jsonb_build_object('correct', f->'correct', 'chosen_explanation', f->'chosen_explanation',
                                   'answer_index', f->'_answer_index', 'explanation', f->'_explanation',
                                   'option_explanations', f->'_option_explanations')
           else jsonb_build_object('correct', f->'correct', 'chosen_explanation', f->'chosen_explanation') end
           order by n), '[]'::jsonb)
    into v_feedback
    from jsonb_array_elements(v_feedback) with ordinality as x(f, n);

  insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
  values (e.partner_id, e.tenant_id, e.id, 'quiz_submit',
          jsonb_build_object('attempt', e.attempt_count + 1, 'correct', v_correct, 'total', v_total,
                             'pass_rate', v_rate, 'passed', v_passed));

  if e.status = 'completed' then
    -- 修了後の受け直し：記録だけ残し、修了日時・合否・正答率は変えない
    update public.enrollments en set attempt_count = least(en.attempt_count + 1, 32767) where en.id = e.id;
  else
    update public.enrollments en
       set attempt_count = least(en.attempt_count + 1, 32767), passed = v_passed,
           score_rate = case when v_total = 0 then 0 else round(100.0 * v_correct / v_total)::smallint end,
           status = case when v_passed then 'completed' else en.status end,
           completed_at = case when v_passed then now() else en.completed_at end,
           started_at = coalesce(en.started_at, now())
     where en.id = e.id;
    if v_passed then
      insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
      values (e.partner_id, e.tenant_id, e.id, 'course_complete', jsonb_build_object('attempt', e.attempt_count + 1));
    end if;
  end if;

  return query select v_correct, v_total, v_passed, v_rate, v_feedback, en.completed_at
                 from public.enrollments en where en.id = e.id;
end
$$;
--> statement-breakpoint
revoke execute on function app.learner_submit_quiz(uuid, integer[]) from public;
--> statement-breakpoint
grant execute on function app.learner_submit_quiz(uuid, integer[]) to app_user;
