-- =============================================================================
-- T08 受講記録・学習ログの保存
--
-- 受講者の書き込みは、この2つの関数だけから行う（直接の更新・追記の権限は外す）。
--   app.learner_record_slide(配信, スライド番号, 滞在秒数)  … スライドを見た記録
--   app.learner_submit_quiz(配信, 回答の配列)               … テストの採点と修了
-- 関数の中で「本人の受講記録か」「配信中か」「スライド番号は正しいか」「全スライドを
-- 見たか」を確かめ、採点も DB の正解で行う（ブラウザから送られた合否は使わない）。
-- 表は追加しない。
-- =============================================================================

drop policy enrollments_self_update on public.enrollments;
--> statement-breakpoint
drop policy learning_events_self_insert on public.learning_events;
--> statement-breakpoint

-- スライドを見た記録。初めての閲覧なら受講開始にする。
-- 滞在秒数は 0〜1800 秒に丸める（席を外したままの時間で記録が膨らまないように）
create function app.learner_record_slide(p_delivery_id uuid, p_slide_index integer, p_duration_sec integer)
returns table (last_slide_index integer, viewed_count integer, slide_count integer)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_member uuid := app.active_member_id();
  e record;
  v_slides integer;
begin
  if v_member is null then
    raise exception '受講者として確認できません' using errcode = '42501';
  end if;
  select en.id, en.partner_id, en.tenant_id, en.status, d.course_version_id into e
    from public.enrollments en join public.deliveries d on d.id = en.delivery_id
   where en.member_id = v_member and en.delivery_id = p_delivery_id and d.status = 'active'
     for update of en;
  if not found then
    raise exception '受講できる配信ではありません' using errcode = '42501';
  end if;
  select count(*) into v_slides from public.slides s where s.course_version_id = e.course_version_id;
  if p_slide_index is null or p_slide_index < 1 or p_slide_index > v_slides then
    raise exception 'スライド番号が正しくありません' using errcode = '22023';
  end if;

  if e.status = 'not_started' then
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type)
    values (e.partner_id, e.tenant_id, e.id, 'course_start');
    update public.enrollments set status = 'in_progress', started_at = coalesce(started_at, now()) where id = e.id;
  end if;
  insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, slide_index, duration_sec)
  values (e.partner_id, e.tenant_id, e.id, 'slide_view', p_slide_index,
          least(greatest(coalesce(p_duration_sec, 0), 0), 1800));
  update public.enrollments en set last_slide_index = greatest(en.last_slide_index, p_slide_index)
   where en.id = e.id;

  return query
    select en.last_slide_index::integer,
           (select count(distinct le.slide_index)::integer from public.learning_events le
             where le.enrollment_id = e.id and le.event_type = 'slide_view'),
           v_slides
      from public.enrollments en where en.id = e.id;
end
$$;
--> statement-breakpoint

-- テストの採点。全スライドを見ていなければ受け付けない。全問正解で修了（1回目の修了日時を残す）
create function app.learner_submit_quiz(p_delivery_id uuid, p_answers integer[])
returns table (correct_count integer, question_count integer, passed boolean,
               answer_indexes integer[], completed_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_member uuid := app.active_member_id();
  e record;
  v_slides integer;
  v_viewed integer;
  v_keys integer[];
  v_total integer;
  v_correct integer := 0;
  v_passed boolean;
  i integer;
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

  select coalesce(array_agg(q.answer_index::integer order by q.position), '{}') into v_keys
    from public.quizzes q where q.course_version_id = e.course_version_id;
  v_total := cardinality(v_keys);
  if cardinality(coalesce(p_answers, '{}')) <> v_total then
    raise exception '回答の数が問題の数と合いません' using errcode = '22023';
  end if;

  for i in 1 .. v_total loop
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
    values (e.partner_id, e.tenant_id, e.id, 'quiz_answer',
            jsonb_build_object('question', i, 'answer', p_answers[i], 'correct', p_answers[i] = v_keys[i],
                               'attempt', e.attempt_count + 1));
    if p_answers[i] = v_keys[i] then v_correct := v_correct + 1; end if;
  end loop;
  v_passed := v_correct = v_total;

  insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
  values (e.partner_id, e.tenant_id, e.id, 'quiz_submit',
          jsonb_build_object('attempt', e.attempt_count + 1, 'correct', v_correct, 'total', v_total, 'passed', v_passed));

  if e.status = 'completed' then
    -- 修了後の受け直し：記録だけ残し、修了日時・合否は変えない
    update public.enrollments en set attempt_count = least(en.attempt_count + 1, 32767) where en.id = e.id;
  elsif v_passed then
    update public.enrollments en
       set attempt_count = least(en.attempt_count + 1, 32767), status = 'completed', passed = true,
           score_rate = 100, completed_at = now(), started_at = coalesce(en.started_at, now())
     where en.id = e.id;
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
    values (e.partner_id, e.tenant_id, e.id, 'course_complete', jsonb_build_object('attempt', e.attempt_count + 1));
  else
    update public.enrollments en
       set attempt_count = least(en.attempt_count + 1, 32767), passed = false,
           score_rate = case when v_total = 0 then 0 else round(100.0 * v_correct / v_total)::smallint end
     where en.id = e.id;
  end if;

  return query select v_correct, v_total, v_passed, v_keys, en.completed_at
                 from public.enrollments en where en.id = e.id;
end
$$;
--> statement-breakpoint
revoke execute on function app.learner_record_slide(uuid, integer, integer),
  app.learner_submit_quiz(uuid, integer[]) from public;
--> statement-breakpoint
grant execute on function app.learner_record_slide(uuid, integer, integer),
  app.learner_submit_quiz(uuid, integer[]) to app_user;
