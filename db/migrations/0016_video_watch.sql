-- =============================================================================
-- 動画の視聴の記録を詳しくする（受講者ごと・動画ごと）と、管理する側での表示
--
-- 0014 の app.learner_record_video（サーバー側の確認つき）を土台にし、学習ログ（learning_events。追記のみ・RLS）に残す。
-- 足したもの：
--   - video_open          動画の画面を開いた（開いた回数）
--   - video_seek_blocked  まだ見ていない位置へ早送りしようとした（部品が戻した。早送りしようとした回数）
--   - payload.played      実際に再生した秒数（前回の記録からの分。ブラウザが測った値を、前回の記録からの経過時間
--                         × 1.1 + 3 秒までに抑える）
-- 再生速度は部品が 1 倍に固定している（変えられない）ため、記録しない。
-- 受講者ごとの記録は、会社の管理者だけが見られる（app.video_watch_by_delivery。RLS で自社の行だけ）。
-- OEM には企業ごとの集計だけ（app.video_watch_by_tenant。受講者個人は出さない。平均は5人以上のときだけ）。
-- =============================================================================
alter table public.learning_events drop constraint learning_events_event_type_check;
--> statement-breakpoint
alter table public.learning_events add constraint learning_events_event_type_check check (event_type in (
  'course_start', 'slide_view', 'quiz_answer', 'quiz_submit', 'course_complete',
  'video_play', 'video_pause', 'video_progress', 'video_open', 'video_seek_blocked'));
--> statement-breakpoint

-- 視聴の記録（0014 の関数に、開いた・早送りしようとした・実際に再生した秒数を足したもの）
--   p_played_seconds：前回の記録から実際に再生した秒数（video_pause / video_progress のとき）
--   p_requested：早送りしようとした位置（video_seek_blocked のとき）
create function app.learner_record_video(p_delivery_id uuid, p_event_type text, p_position numeric,
                                         p_ranges jsonb, p_watched_seconds numeric, p_reason text, p_chapter integer,
                                         p_played_seconds numeric, p_requested numeric)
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
  v_last timestamptz;
  v_played numeric := null;
begin
  if v_member is null then
    raise exception '受講者として確認できません' using errcode = '42501';
  end if;
  if p_event_type is null
     or p_event_type not in ('video_open', 'video_play', 'video_pause', 'video_progress', 'video_seek_blocked') then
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

  -- 前回の再生の記録（再生・停止・途中の記録）の日時。実際に再生した秒数の上限の計算に使う
  select max(le.occurred_at) into v_last from public.learning_events le
   where le.enrollment_id = e.id and le.event_type in ('video_play', 'video_pause', 'video_progress');

  -- 開いただけ・早送りしようとしただけでは、受講を始めたことにしない
  if e.status = 'not_started' and p_event_type not in ('video_open', 'video_seek_blocked') then
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
    values (e.partner_id, e.tenant_id, e.id, 'course_start', jsonb_build_object('mode', 'video'));
    update public.enrollments en set status = 'in_progress', started_at = coalesce(en.started_at, now()) where en.id = e.id;
  end if;

  -- 実際に再生した秒数は、前回の記録からの経過時間 × 1.1 + 3 秒まで（初回・前回がないときは 0）
  if p_event_type in ('video_pause', 'video_progress') and p_played_seconds is not null then
    if p_played_seconds < 0 or p_played_seconds > 86400 then
      raise exception '再生した時間が正しくありません' using errcode = '22023';
    end if;
    v_played := round(least(p_played_seconds,
                            case when v_last is null then 0 else extract(epoch from now() - v_last) * 1.1 + 3 end), 1);
  end if;

  if p_event_type = 'video_open' then
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
    values (e.partner_id, e.tenant_id, e.id, 'video_open',
            jsonb_build_object('position', round(p_position, 1), 'video_sha256', v.sha256));
    v_new := e.video_ranges;
  elsif p_event_type = 'video_seek_blocked' then
    if p_requested is null or p_requested < 0 or p_requested > v.duration_sec + 1 then
      raise exception '早送りの位置が正しくありません' using errcode = '22023';
    end if;
    -- つまみを動かし続けると何度も届くので、1秒以内に続けて届いた分は1回にまとめる
    if not exists (select 1 from public.learning_events le
                    where le.enrollment_id = e.id and le.event_type = 'video_seek_blocked'
                      and le.occurred_at > now() - interval '1 second') then
      insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
      values (e.partner_id, e.tenant_id, e.id, 'video_seek_blocked',
              jsonb_build_object('position', round(p_position, 1), 'requested', round(p_requested, 1)));
    end if;
    v_new := e.video_ranges;
  elsif p_event_type = 'video_play' then
    update public.enrollments en set video_checked_at = coalesce(en.video_checked_at, now()) where en.id = e.id;
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
    values (e.partner_id, e.tenant_id, e.id, 'video_play',
            jsonb_build_object('position', round(p_position, 1), 'video_sha256', v.sha256));
    v_new := e.video_ranges;
  elsif p_event_type = 'video_pause' then
    insert into public.learning_events (partner_id, tenant_id, enrollment_id, event_type, duration_sec, payload)
    values (e.partner_id, e.tenant_id, e.id, 'video_pause', v_watched,
            jsonb_strip_nulls(jsonb_build_object('position', round(p_position, 1), 'played', v_played)));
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
            jsonb_strip_nulls(jsonb_build_object('reason', p_reason, 'chapter', p_chapter, 'position', round(p_position, 1),
                               'ranges', v_new, 'chapters_done', to_jsonb(v_done), 'completed', v_complete,
                               'accepted', v_accept, 'video_sha256', v.sha256, 'played', v_played)));
  end if;

  return query
    select en.video_completed_at is not null, v_accept, v_new, app.video_chapters_done(v_new, v.chapters)
      from public.enrollments en where en.id = e.id;
end
$$;
--> statement-breakpoint
revoke execute on function app.learner_record_video(uuid, text, numeric, jsonb, numeric, text, integer, numeric, numeric) from public;
--> statement-breakpoint
grant execute on function app.learner_record_video(uuid, text, numeric, jsonb, numeric, text, integer, numeric, numeric) to app_user;
--> statement-breakpoint
-- これまでの呼び方（0014）は、新しい関数に渡す（新しいアプリに入れ替わるまでの間のため）
create or replace function app.learner_record_video(p_delivery_id uuid, p_event_type text, p_position numeric,
                                                    p_ranges jsonb, p_watched_seconds numeric, p_reason text, p_chapter integer)
returns table (completed boolean, accepted boolean, ranges jsonb, chapters_done integer[])
language sql volatile security definer set search_path = ''
as $$
  select * from app.learner_record_video(p_delivery_id, p_event_type, p_position, p_ranges, p_watched_seconds,
                                         p_reason, p_chapter, null::numeric, null::numeric)
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 会社の管理者：配信ごとの、受講者一人ひとりの視聴の記録。呼ぶ人の権限で動く（RLS で自社の行だけ。OEM には0行）
-- ---------------------------------------------------------------------------
create function app.video_watch_by_delivery(p_delivery_id uuid)
returns table (enrollment_id uuid, member_id uuid, member_name text, member_email text, department text,
               status text, duration_sec numeric, watched_sec numeric, watched_pct integer,
               chapters_done integer, chapters_total integer, played_sec numeric, last_position numeric,
               first_watched_at timestamptz, last_watched_at timestamptz, open_count integer,
               seek_blocked_count integer, video_completed_at timestamptz)
language sql stable security invoker set search_path = ''
as $$
  select en.id, m.id, m.name, m.email, m.department, en.status,
         cv.duration_sec,
         round(app.video_ranges_length(en.video_ranges), 1),
         case when cv.duration_sec > 0
              then least(100, floor(100 * app.video_ranges_length(en.video_ranges) / cv.duration_sec))::integer end,
         case when cv.id is not null then cardinality(app.video_chapters_done(en.video_ranges, cv.chapters)) end,
         case when cv.id is not null then jsonb_array_length(cv.chapters) end,
         coalesce(ev.played, 0),
         ev.last_position,
         ev.first_at, ev.last_at,
         coalesce(ev.opens, 0), coalesce(ev.seeks, 0),
         en.video_completed_at
    from public.enrollments en
    join public.deliveries d on d.id = en.delivery_id
    join public.members m on m.id = en.member_id
    left join public.course_videos cv on cv.id = en.video_id
    left join lateral (
      select sum((le.payload->>'played')::numeric) filter (where le.payload ? 'played') as played,
             min(le.occurred_at) filter (where le.event_type in ('video_play', 'video_pause', 'video_progress')) as first_at,
             max(le.occurred_at) filter (where le.event_type in ('video_play', 'video_pause', 'video_progress')) as last_at,
             count(*) filter (where le.event_type = 'video_open')::integer as opens,
             count(*) filter (where le.event_type = 'video_seek_blocked')::integer as seeks,
             (array_agg((le.payload->>'position')::numeric order by le.occurred_at desc, le.id desc)
               filter (where le.event_type in ('video_play', 'video_pause', 'video_progress')))[1] as last_position
        from public.learning_events le
       where le.tenant_id = en.tenant_id and le.enrollment_id = en.id and le.event_type like 'video\_%'
    ) ev on true
   where en.delivery_id = p_delivery_id
   order by m.department nulls last, m.name
$$;
--> statement-breakpoint
revoke execute on function app.video_watch_by_delivery(uuid) from public;
--> statement-breakpoint
grant execute on function app.video_watch_by_delivery(uuid) to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- OEM：企業ごとの集計だけ（受講者個人は出さない）。平均（視聴した範囲・再生時間）は、視聴した人が5人以上のときだけ
-- ---------------------------------------------------------------------------
create function app.video_watch_by_tenant()
returns table (tenant_id uuid, tenant_name text, video_deliveries integer, learners integer, viewers integer,
               completed integer, avg_watched_pct integer, total_played_sec numeric, avg_played_sec numeric)
language sql stable security definer set search_path = ''
as $$
  with en as (
    select en.tenant_id, en.id, en.video_completed_at, en.video_ranges, cv.duration_sec,
           (select sum((le.payload->>'played')::numeric) from public.learning_events le
             where le.tenant_id = en.tenant_id and le.enrollment_id = en.id and le.payload ? 'played') as played,
           exists (select 1 from public.learning_events le
                    where le.tenant_id = en.tenant_id and le.enrollment_id = en.id
                      and le.event_type in ('video_play', 'video_pause', 'video_progress')) as viewed
      from public.enrollments en
      join public.deliveries d on d.id = en.delivery_id and d.learning_mode = 'video'
      left join public.course_videos cv on cv.id = en.video_id
     where en.partner_id = app.active_partner_id()
  ), agg as (
    select en.tenant_id,
           count(*)::integer as learners,
           count(*) filter (where en.viewed)::integer as viewers,
           count(*) filter (where en.video_completed_at is not null)::integer as completed,
           avg(least(100, 100 * app.video_ranges_length(en.video_ranges) / nullif(en.duration_sec, 0)))
             filter (where en.viewed) as avg_pct,
           coalesce(sum(en.played), 0) as total_played
      from en group by en.tenant_id
  )
  select t.id, t.display_name,
         (select count(*)::integer from public.deliveries d where d.tenant_id = t.id and d.learning_mode = 'video'),
         coalesce(a.learners, 0), coalesce(a.viewers, 0), coalesce(a.completed, 0),
         case when coalesce(a.viewers, 0) >= 5 then round(a.avg_pct)::integer end,
         case when coalesce(a.viewers, 0) >= 5 then round(a.total_played, 0) end,
         case when coalesce(a.viewers, 0) >= 5 then round(a.total_played / a.viewers, 0) end
    from public.tenants t left join agg a on a.tenant_id = t.id
   where t.partner_id = app.active_partner_id() and t.status <> 'deleted'
   order by t.display_name
$$;
--> statement-breakpoint
revoke execute on function app.video_watch_by_tenant() from public;
--> statement-breakpoint
grant execute on function app.video_watch_by_tenant() to app_user;
