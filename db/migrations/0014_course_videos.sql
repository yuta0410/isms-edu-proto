-- =============================================================================
-- V07・V08：動画教材（書き出した MP4 の記録・配信ごとの受講形式・視聴の記録）
--
-- - course_videos：書き出した動画（R2 に置いた MP4）を教材の版に紐づける。1つの版に、全社共通の動画
--   （tenant_id が空）と、会社ごとの動画（その会社の社内規定を反映したもの）を置ける。
--   受講画面では、その会社の動画があればそれを、なければ共通の動画を使う。
--   書き込みは運営のスクリプト（DB の所有者。npm run video:upload）だけ。アプリ（app_user）は読むだけ。
-- - deliveries.learning_mode：配信ごとの受講形式（slides＝スライド / video＝動画）。会社の管理者が配信の
--   ときに選ぶ。動画のない教材では video にできない（トリガー）。
-- - enrollments.video_*：続きから再生するための視聴済みの範囲と、最後まで見た日時。
-- - 受講者の書き込みは関数 app.learner_record_video だけ（T08 の learner_record_slide と同じ作り）。
--   視聴済みの範囲はブラウザから届くが、「前回の記録からの経過時間 × 1.1 + 3 秒」を超えて増えた分は
--   受け付けない（早送り・開発者ツールでの書き換えへの対策）。最後まで見たかの判定もサーバーで行う。
-- - 確認テスト（app.learner_submit_quiz）は、動画の配信では「最後まで見たか」を確かめる
--   （動画が消されていたら、受講画面と同じくスライドの閲覧で確かめる）。
-- =============================================================================

create table public.course_videos (
  id                 uuid primary key default gen_random_uuid(),
  course_version_id  uuid not null references public.course_versions (id) on delete cascade,
  partner_id         uuid references public.partners (id),
  tenant_id          uuid,
  lesson_id          text not null check (lesson_id ~ '^[a-z0-9][a-z0-9-]*$' and char_length(lesson_id) <= 100),
  storage_path       text not null check (storage_path ~ '^videos/[A-Za-z0-9._/-]+\.mp4$'),
  poster_path        text check (poster_path ~ '^videos/[A-Za-z0-9._/-]+\.png$'),
  sha256             text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes         bigint not null check (size_bytes > 0),
  duration_sec       numeric(8, 3) not null check (duration_sec > 0 and duration_sec <= 7200),
  chapters           jsonb not null check (jsonb_typeof(chapters) = 'array' and jsonb_array_length(chapters) between 1 and 100),
  voice_credit       text check (char_length(voice_credit) between 1 and 200),
  render_seconds     integer check (render_seconds >= 0),
  rendered_at        timestamptz,
  uploaded_at        timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  check (tenant_id is null or partner_id is not null),
  unique nulls not distinct (course_version_id, tenant_id)
);
--> statement-breakpoint
create index course_videos_tenant_idx on public.course_videos (tenant_id);
--> statement-breakpoint

-- 動画の会社・パートナーが、教材の版の範囲と合っているか。下書きの版には付けない
create function app.course_videos_check() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v record;
begin
  select cv.partner_id, cv.tenant_id, cv.status into v from public.course_versions cv where cv.id = new.course_version_id;
  if not found then
    raise exception '教材の版が見つかりません' using errcode = '23503';
  end if;
  if v.status = 'draft' then
    raise exception '下書きの版には動画を付けられません（承認してから）' using errcode = '22023';
  end if;
  if new.tenant_id is null then
    new.partner_id := v.partner_id;
    if v.tenant_id is not null then
      raise exception '自社版の教材の動画には会社を指定してください' using errcode = '22023';
    end if;
  else
    if v.tenant_id is not null and v.tenant_id <> new.tenant_id then
      raise exception '別の会社の教材には付けられません' using errcode = '22023';
    end if;
    if v.partner_id is not null and v.partner_id <> new.partner_id then
      raise exception '別のパートナーの教材には付けられません' using errcode = '22023';
    end if;
  end if;
  -- 章（チャプター）の形：{ index, title, start, end } が並び、0 〜 動画の長さに収まる
  if exists (select 1 from jsonb_array_elements(new.chapters) c
              where jsonb_typeof(c->'index') <> 'number' or jsonb_typeof(c->'start') <> 'number'
                 or jsonb_typeof(c->'end') <> 'number' or jsonb_typeof(c->'title') <> 'string'
                 or (c->>'start')::numeric < 0 or (c->>'end')::numeric <= (c->>'start')::numeric
                 or (c->>'end')::numeric > new.duration_sec + 0.5) then
    raise exception 'チャプターの形が正しくありません' using errcode = '22023';
  end if;
  return new;
end
$$;
--> statement-breakpoint
create trigger course_videos_check before insert or update on public.course_videos
  for each row execute function app.course_videos_check();
--> statement-breakpoint

alter table public.course_videos enable row level security;
--> statement-breakpoint
alter table public.course_videos force row level security;
--> statement-breakpoint
revoke all on public.course_videos from app_user;
--> statement-breakpoint
grant select on public.course_videos to app_user;
--> statement-breakpoint
-- 見える範囲は教材と同じ考え方：共通の動画は教材が見える人、会社の動画はその会社（管理者・受講者）と担当 OEM
create policy course_videos_select on public.course_videos for select to app_user
  using ((tenant_id is null and partner_id is null and (select app.context_partner_id()) is not null)
         or (tenant_id is null and partner_id = (select app.context_partner_id()))
         or tenant_id = (select app.active_tenant_id())
         or tenant_id = (select app.learner_tenant_id())
         or partner_id = (select app.active_partner_id()));
--> statement-breakpoint

-- 配信（版と会社）に使う動画。会社の動画があればそれ、なければ共通の動画（関数の中だけで使う）
create function app.video_for(p_version_id uuid, p_tenant_id uuid) returns uuid
language sql stable security definer set search_path = ''
as $$
  select v.id from public.course_videos v
   where v.course_version_id = p_version_id and (v.tenant_id = p_tenant_id or v.tenant_id is null)
   order by v.tenant_id nulls last
   limit 1
$$;
--> statement-breakpoint
revoke execute on function app.video_for(uuid, uuid) from public;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 配信ごとの受講形式
-- ---------------------------------------------------------------------------
alter table public.deliveries
  add column learning_mode text not null default 'slides' check (learning_mode in ('slides', 'video'));
--> statement-breakpoint
create function app.deliveries_mode_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.learning_mode = 'video' and app.video_for(new.course_version_id, new.tenant_id) is null then
    raise exception 'この教材には動画がまだありません（動画で受講する配信にはできません）' using errcode = '22023';
  end if;
  return new;
end
$$;
--> statement-breakpoint
create trigger deliveries_mode_check before insert or update of learning_mode, course_version_id on public.deliveries
  for each row execute function app.deliveries_mode_check();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 視聴の記録（受講者ごと）
-- ---------------------------------------------------------------------------
alter table public.enrollments
  add column video_id uuid references public.course_videos (id) on delete set null,
  add column video_ranges jsonb not null default '[]'::jsonb check (jsonb_typeof(video_ranges) = 'array'),
  add column video_checked_at timestamptz,
  add column video_completed_at timestamptz;
--> statement-breakpoint

-- 視聴済みの範囲 [[開始, 終了], …]（秒）を確かめ、並べて重なり・すき間 0.25 秒以内をまとめる。
-- 形が崩れている・動画の長さを超えているときは例外（22023）
create function app.video_ranges_merge(p_ranges jsonb, p_max numeric) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  r record;
  v_out jsonb := '[]'::jsonb;
  cs numeric;
  ce numeric;
  v_e numeric;
begin
  if p_ranges is null or p_ranges = 'null'::jsonb then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_ranges) <> 'array' or jsonb_array_length(p_ranges) > 400 then
    raise exception '視聴の範囲の形が正しくありません' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_ranges) x
              where jsonb_typeof(x) <> 'array' or jsonb_array_length(x) <> 2
                 or jsonb_typeof(x->0) <> 'number' or jsonb_typeof(x->1) <> 'number') then
    raise exception '視聴の範囲の形が正しくありません' using errcode = '22023';
  end if;
  for r in select least((x->>0)::numeric, (x->>1)::numeric) as s, greatest((x->>0)::numeric, (x->>1)::numeric) as e
             from jsonb_array_elements(p_ranges) x order by 1, 2 loop
    if r.s < 0 or r.e > p_max + 0.5 then
      raise exception '視聴の範囲が動画の長さを超えています' using errcode = '22023';
    end if;
    v_e := least(r.e, p_max);
    if v_e <= r.s then
      continue;
    end if;
    if cs is null then
      cs := r.s; ce := v_e;
    elsif r.s <= ce + 0.25 then
      ce := greatest(ce, v_e);
    else
      v_out := v_out || jsonb_build_array(jsonb_build_array(round(cs, 3), round(ce, 3)));
      cs := r.s; ce := v_e;
    end if;
  end loop;
  if cs is not null then
    v_out := v_out || jsonb_build_array(jsonb_build_array(round(cs, 3), round(ce, 3)));
  end if;
  return v_out;
end
$$;
--> statement-breakpoint
-- 範囲の長さの合計（秒。まとめた後の範囲に使う）
create function app.video_ranges_length(p_ranges jsonb) returns numeric
language sql immutable set search_path = ''
as $$
  select coalesce(sum((x->>1)::numeric - (x->>0)::numeric), 0) from jsonb_array_elements(coalesce(p_ranges, '[]'::jsonb)) x
$$;
--> statement-breakpoint
-- 視聴済みのチャプター（その区間の 95% 以上を見た）の番号。video/src/player/watch.ts の chapterProgress と同じ計算
create function app.video_chapters_done(p_ranges jsonb, p_chapters jsonb) returns integer[]
language sql immutable set search_path = ''
as $$
  select coalesce(array_agg(ch.idx order by ch.idx), '{}')
    from (select (c->>'index')::integer as idx, (c->>'start')::numeric as cs, (c->>'end')::numeric as ce
            from jsonb_array_elements(p_chapters) c) ch
   where (select coalesce(sum(greatest(0, least(ch.ce, (r->>1)::numeric) - greatest(ch.cs, (r->>0)::numeric))), 0)
            from jsonb_array_elements(coalesce(p_ranges, '[]'::jsonb)) r)
         >= 0.95 * greatest(ch.ce - ch.cs, 0.001)
$$;
--> statement-breakpoint

-- 視聴の記録。p_event_type：video_play / video_pause / video_progress
--   video_progress のとき p_ranges（ブラウザの視聴済みの範囲）を、保存済みの範囲と合わせて保存する。
--   増えた長さが「前回受け付けた時点（初回は最初の再生）からの経過秒 × 1.1 + 3」を超えるときは受け付けない
--   （accepted = false。記録は残すが、範囲は保存しない）。全チャプターを見終えたら video_completed_at を入れる
create function app.learner_record_video(p_delivery_id uuid, p_event_type text, p_position numeric,
                                         p_ranges jsonb, p_watched_seconds numeric, p_reason text, p_chapter integer)
returns table (completed boolean, accepted boolean, ranges jsonb, chapters_done integer[])
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_member uuid := app.active_member_id();
  e record;
  v record;
  v_new jsonb;
  v_gain numeric;
  v_allowed numeric;
  v_accept boolean := true;
  v_done integer[];
  v_complete boolean;
  v_watched integer := least(greatest(round(coalesce(p_watched_seconds, 0)), 0), 86400)::integer;
begin
  if v_member is null then
    raise exception '受講者として確認できません' using errcode = '42501';
  end if;
  if p_event_type is null or p_event_type not in ('video_play', 'video_pause', 'video_progress') then
    raise exception '記録の種類が正しくありません' using errcode = '22023';
  end if;
  select en.id, en.partner_id, en.tenant_id, en.status, en.video_id, en.video_ranges, en.video_checked_at,
         en.video_completed_at, d.course_version_id, d.learning_mode into e
    from public.enrollments en join public.deliveries d on d.id = en.delivery_id
   where en.member_id = v_member and en.delivery_id = p_delivery_id and d.status = 'active'
     for update of en;
  if not found then
    raise exception '受講できる配信ではありません' using errcode = '42501';
  end if;
  if e.learning_mode <> 'video' then
    raise exception '動画で受講する配信ではありません' using errcode = 'P0001';
  end if;
  select cv.id, cv.sha256, cv.duration_sec, cv.chapters into v
    from public.course_videos cv where cv.id = app.video_for(e.course_version_id, e.tenant_id);
  if not found then
    raise exception '動画が見つかりません' using errcode = 'P0001';
  end if;
  if p_position is null or p_position < 0 or p_position > v.duration_sec + 1 then
    raise exception '再生位置が正しくありません' using errcode = '22023';
  end if;

  -- 動画が差し替わっていたら、視聴済みの範囲は新しい動画で数え直す（最後まで見た日時は残す）
  if e.video_id is distinct from v.id then
    update public.enrollments en set video_id = v.id, video_ranges = '[]'::jsonb, video_checked_at = null where en.id = e.id;
    e.video_ranges := '[]'::jsonb;
    e.video_checked_at := null;
  end if;

  if e.status = 'not_started' then
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
    values (e.partner_id, e.tenant_id, e.id, 'course_start', jsonb_build_object('mode', 'video'));
    update public.enrollments en set status = 'in_progress', started_at = coalesce(en.started_at, now()) where en.id = e.id;
  end if;

  if p_event_type = 'video_play' then
    update public.enrollments en set video_checked_at = coalesce(en.video_checked_at, now()) where en.id = e.id;
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
    values (e.partner_id, e.tenant_id, e.id, 'video_play',
            jsonb_build_object('position', round(p_position, 1), 'video_sha256', v.sha256));
    v_new := e.video_ranges;
  elsif p_event_type = 'video_pause' then
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, duration_sec, payload)
    values (e.partner_id, e.tenant_id, e.id, 'video_pause', v_watched, jsonb_build_object('position', round(p_position, 1)));
    v_new := e.video_ranges;
  else
    if p_reason is null or p_reason not in ('interval', 'chapter', 'ended', 'leave') then
      raise exception '記録の理由が正しくありません' using errcode = '22023';
    end if;
    if p_ranges is not null and jsonb_typeof(p_ranges) = 'array' and jsonb_array_length(p_ranges) > 200 then
      raise exception '視聴の範囲が多すぎます' using errcode = '22023';
    end if;
    v_new := app.video_ranges_merge(e.video_ranges || coalesce(app.video_ranges_merge(p_ranges, v.duration_sec), '[]'::jsonb),
                                    v.duration_sec);
    v_gain := app.video_ranges_length(v_new) - app.video_ranges_length(e.video_ranges);
    v_allowed := extract(epoch from now() - coalesce(e.video_checked_at, now())) * 1.1 + 3;
    if v_gain > v_allowed then
      v_accept := false;
      v_new := e.video_ranges;
    elsif v_gain > 0 then
      update public.enrollments en set video_ranges = v_new, video_checked_at = now() where en.id = e.id;
    end if;
    v_done := app.video_chapters_done(v_new, v.chapters);
    v_complete := cardinality(v_done) >= jsonb_array_length(v.chapters);
    if v_complete and e.video_completed_at is null then
      update public.enrollments en set video_completed_at = now() where en.id = e.id;
    end if;
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, duration_sec, payload)
    values (e.partner_id, e.tenant_id, e.id, 'video_progress', v_watched,
            jsonb_build_object('reason', p_reason, 'chapter', p_chapter, 'position', round(p_position, 1),
                               'ranges', v_new, 'chapters_done', to_jsonb(v_done), 'completed', v_complete,
                               'accepted', v_accept, 'video_sha256', v.sha256));
  end if;

  return query
    select en.video_completed_at is not null, v_accept, v_new, app.video_chapters_done(v_new, v.chapters)
      from public.enrollments en where en.id = e.id;
end
$$;
--> statement-breakpoint
revoke execute on function app.learner_record_video(uuid, text, numeric, jsonb, numeric, text, integer) from public;
--> statement-breakpoint
grant execute on function app.learner_record_video(uuid, text, numeric, jsonb, numeric, text, integer) to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 確認テスト：動画の配信では「最後まで見たか」を確かめる（0006 の関数を置き換え。引数・戻り値は同じ）
-- ---------------------------------------------------------------------------
create or replace function app.learner_submit_quiz(p_delivery_id uuid, p_answers integer[])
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
  select en.id, en.partner_id, en.tenant_id, en.status, en.attempt_count, en.video_completed_at,
         d.course_version_id, d.learning_mode into e
    from public.enrollments en join public.deliveries d on d.id = en.delivery_id
   where en.member_id = v_member and en.delivery_id = p_delivery_id and d.status = 'active'
     for update of en;
  if not found then
    raise exception '受講できる配信ではありません' using errcode = '42501';
  end if;

  -- 動画の配信でも、動画がなくなっていれば（受講画面はスライドを出すので）スライドの閲覧で確かめる
  if e.learning_mode = 'video' and app.video_for(e.course_version_id, e.tenant_id) is not null then
    if e.video_completed_at is null then
      raise exception '動画を最後まで見てからテストを受けてください' using errcode = 'P0001';
    end if;
  else
    select count(*) into v_slides from public.slides s where s.course_version_id = e.course_version_id;
    select count(distinct le.slide_index) into v_viewed from public.learning_events le
     where le.enrollment_id = e.id and le.event_type = 'slide_view';
    if v_viewed < v_slides then
      raise exception 'すべてのスライドを見てからテストを受けてください' using errcode = 'P0001';
    end if;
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
                             'pass_rate', v_rate, 'passed', v_passed, 'mode', e.learning_mode));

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
