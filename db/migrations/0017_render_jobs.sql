-- =============================================================================
-- 動画の書き出しの依頼（render_jobs）と、その状態の記録（render_job_events）
--
-- - 1回の依頼につき render_jobs を1行（だれが・どの会社として・どの版を・どこへ書き出すか）。依頼の行は変えない
-- - 状態（待ち queued → 書き出し中 rendering → 完了 succeeded／失敗 failed）は render_job_events に追記していく。
--   今の状態は最後の行。どちらの表も追記のみ（変更・削除はトリガーで禁止。会社の削除コマンドだけが外す）
-- - 依頼は app.request_render だけ（会社の管理者・OEM）。会社はプランの「動画の生成」（video_generate）が必要。
--   同じ会社（OEM はパートナー）で同時に書き出すのは1本まで
-- - 状態の更新は app.render_job_mark（書き出し用のサーバーへの送信の結果）と app.render_job_finish（サーバーからの
--   完了の知らせ）。アプリはサーバーの署名を確かめてから呼ぶ。完了なら course_videos に登録する
-- - 見えるのは、会社の管理者が自社の依頼、OEM が自分のパートナーの依頼（各社と OEM の分）
-- - 詳しい受け渡しの形は docs/render-contract.md
-- =============================================================================

-- 契約プランの機能に「動画の生成」を足す（モニターは使える）
alter table public.plan_features drop constraint plan_features_feature_check;
--> statement-breakpoint
alter table public.plan_features add constraint plan_features_feature_check
  check (feature in ('deck_generate', 'deck_customize', 'policy_extract', 'video_lesson', 'video_generate'));
--> statement-breakpoint
insert into public.plan_features (plan_code, feature, enabled, monthly_limit) values ('monitor', 'video_generate', true, null);
--> statement-breakpoint

create table public.render_jobs (
  id                 uuid primary key default gen_random_uuid(),
  created_at         timestamptz not null default now(),
  partner_id         uuid not null references public.partners (id),
  -- 空は OEM・運営の依頼（共通の動画になる）
  tenant_id          uuid,
  course_version_id  uuid not null references public.course_versions (id),
  requested_by       uuid references auth.users (id) on delete set null,
  -- 承認したときの版の中身のハッシュ（course_versions.content_sha256）
  content_hash       text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  voice              text not null check (char_length(voice) between 1 and 100),
  output_key         text not null unique check (output_key ~ '^videos/[A-Za-z0-9._/-]+\.mp4$'),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id)
);
--> statement-breakpoint
create index render_jobs_scope_idx on public.render_jobs (partner_id, created_at);
--> statement-breakpoint
create index render_jobs_tenant_idx on public.render_jobs (tenant_id, created_at);
--> statement-breakpoint
create index render_jobs_version_idx on public.render_jobs (course_version_id);
--> statement-breakpoint

create table public.render_job_events (
  id               bigint generated always as identity primary key,
  job_id           uuid not null references public.render_jobs (id),
  -- 依頼の行からコピー（RLS 用）
  partner_id       uuid not null,
  tenant_id        uuid,
  created_at       timestamptz not null default now(),
  status           text not null check (status in ('queued', 'rendering', 'succeeded', 'failed')),
  error            text check (char_length(error) <= 500),
  duration_sec     numeric(8, 3) check (duration_sec > 0 and duration_sec <= 7200),
  size_bytes       bigint check (size_bytes > 0),
  render_seconds   numeric(10, 1) check (render_seconds >= 0),
  chapters         jsonb check (jsonb_typeof(chapters) = 'array'),
  course_video_id  uuid references public.course_videos (id) on delete set null,
  check (status <> 'succeeded' or (duration_sec is not null and size_bytes is not null and course_video_id is not null))
);
--> statement-breakpoint
create index render_job_events_job_idx on public.render_job_events (job_id, id);
--> statement-breakpoint
create index render_job_events_scope_idx on public.render_job_events (partner_id, created_at);
--> statement-breakpoint

create function app.render_jobs_append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception '% is append-only (% is not allowed)', tg_table_name, tg_op using errcode = 'insufficient_privilege';
end
$$;
--> statement-breakpoint
create trigger render_jobs_append_only before update or delete on public.render_jobs
  for each row execute function app.render_jobs_append_only();
--> statement-breakpoint
create trigger render_job_events_append_only before update or delete on public.render_job_events
  for each row execute function app.render_jobs_append_only();
--> statement-breakpoint

alter table public.render_jobs enable row level security;
--> statement-breakpoint
alter table public.render_jobs force row level security;
--> statement-breakpoint
alter table public.render_job_events enable row level security;
--> statement-breakpoint
alter table public.render_job_events force row level security;
--> statement-breakpoint
revoke all on public.render_jobs, public.render_job_events from app_user;
--> statement-breakpoint
grant select on public.render_jobs, public.render_job_events to app_user;
--> statement-breakpoint
create policy render_jobs_select on public.render_jobs for select to app_user
  using (tenant_id = (select app.active_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy render_job_events_select on public.render_job_events for select to app_user
  using (tenant_id = (select app.active_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint

-- 依頼の今の状態（最後の記録）
create function app.render_job_status(p_job_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select e.status from public.render_job_events e where e.job_id = p_job_id order by e.id desc limit 1
$$;
--> statement-breakpoint
revoke execute on function app.render_job_status(uuid) from public;
--> statement-breakpoint

-- 完了の知らせを受けたときに、書き出し先と今の状態を読む（アプリが署名を確かめてから呼ぶ。文脈なし）
create function app.render_job_target(p_job_id uuid) returns table (output_key text, status text)
language sql stable security definer set search_path = ''
as $$
  select j.output_key, app.render_job_status(j.id) from public.render_jobs j where j.id = p_job_id
$$;
--> statement-breakpoint
revoke execute on function app.render_job_target(uuid) from public;
--> statement-breakpoint
grant execute on function app.render_job_target(uuid) to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 書き出しを依頼する（会社の管理者・OEM）。依頼の行と「待ち」の記録を作り、サーバーに送る中身の鍵を返す。
-- p_timeout_minutes：これより前から「待ち」「書き出し中」のままの依頼は、時間切れの失敗として閉じる
-- （サーバーから知らせが来なかった依頼で、その会社がずっと依頼できなくなるのを防ぐ）
-- ---------------------------------------------------------------------------
create function app.request_render(p_version_id uuid, p_voice text, p_timeout_minutes integer, p_content_hash text)
returns table (job_id uuid, tenant_id uuid, partner_id uuid, content_hash text, output_key text)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.active_tenant_id();
  v_partner uuid;
  v record;
  f record;
  j record;
  v_job uuid := gen_random_uuid();
  v_key text;
  v_hash text;
begin
  if v_user is null then
    raise exception 'ログインが必要です' using errcode = '42501';
  end if;
  if v_tenant is not null then
    if not app.can_edit_tenant() then
      raise exception '動画の書き出しを依頼する権限がありません' using errcode = '42501';
    end if;
    select t.partner_id into v_partner from public.tenants t where t.id = v_tenant;
    select * into f from app.plan_feature(v_tenant, 'video_generate');
    if not coalesce(f.enabled, false) then
      raise exception 'ご契約のプラン（%）では、動画の生成は使えません', coalesce(f.plan_name, '不明')
        using errcode = '42501', hint = 'plan_feature';
    end if;
  else
    v_partner := app.active_partner_id();
    if v_partner is null then
      raise exception '動画の書き出しを依頼する権限がありません' using errcode = '42501';
    end if;
  end if;
  if p_voice is null or char_length(p_voice) not between 1 and 100 then
    raise exception '声の指定が正しくありません' using errcode = '22023';
  end if;

  -- 依頼できる版：承認済みで、この会社（OEM はパートナー）が使える教材の、今の版
  select cv.id, cv.status, cv.partner_id, cv.tenant_id, cv.content_sha256, c.current_version_id
    into v
    from public.course_versions cv join public.courses c on c.id = cv.course_id
   where cv.id = p_version_id and c.archived_at is null;
  if not found
     or (v.tenant_id is not null and v.tenant_id is distinct from v_tenant)
     or (v.partner_id is not null and v.partner_id <> v_partner) then
    raise exception '教材の版が見つかりません' using errcode = '42501';
  end if;
  if v.status <> 'approved' or v.current_version_id is distinct from v.id then
    raise exception '動画にできるのは、承認済みの今の版だけです' using errcode = '22023';
  end if;
  -- 内容のハッシュ：承認のときに記録したもの。古いデータで記録がなければ、アプリが版の中身から計算した値
  v_hash := coalesce(v.content_sha256, p_content_hash);
  if v_hash is null or v_hash !~ '^[0-9a-f]{64}$' then
    raise exception '版の内容のハッシュが正しくありません' using errcode = '22023';
  end if;

  -- 同じ会社（OEM はパートナー）で同時に書き出すのは1本まで。時間切れの依頼は失敗として閉じる
  perform pg_advisory_xact_lock(hashtext('isms.render:' || coalesce(v_tenant::text, 'p:' || v_partner::text)));
  for j in
    select r.id, r.created_at, r.partner_id, r.tenant_id from public.render_jobs r
     where r.partner_id = v_partner and r.tenant_id is not distinct from v_tenant
       and app.render_job_status(r.id) in ('queued', 'rendering')
  loop
    if j.created_at < now() - make_interval(mins => greatest(coalesce(p_timeout_minutes, 120), 5)) then
      insert into public.render_job_events (job_id, partner_id, tenant_id, status, error)
      values (j.id, j.partner_id, j.tenant_id, 'failed', '時間切れ（書き出し用のサーバーから完了の知らせが届きませんでした）');
    else
      raise exception '書き出し中の動画があります。終わってから依頼してください（同時に書き出せるのは1本まで）'
        using errcode = '55P03', hint = 'render_busy';
    end if;
  end loop;

  v_key := 'videos/' || coalesce(v_tenant::text, 'shared') || '/' || v.id::text || '/' || v_job::text || '.mp4';
  insert into public.render_jobs (id, partner_id, tenant_id, course_version_id, requested_by, content_hash, voice, output_key)
  values (v_job, v_partner, v_tenant, v.id, v_user, v_hash, p_voice, v_key);
  insert into public.render_job_events (job_id, partner_id, tenant_id, status) values (v_job, v_partner, v_tenant, 'queued');
  return query select v_job, v_tenant, v_partner, v_hash, v_key;
end
$$;
--> statement-breakpoint
revoke execute on function app.request_render(uuid, text, integer, text) from public;
--> statement-breakpoint
grant execute on function app.request_render(uuid, text, integer, text) to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- サーバーへの送信の結果を記録する（待ち → 書き出し中／失敗）。アプリだけが呼ぶ（文脈なしでも呼べる）
-- ---------------------------------------------------------------------------
create function app.render_job_mark(p_job_id uuid, p_status text, p_error text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r record;
begin
  if p_status not in ('rendering', 'failed') then
    raise exception '状態の種類が正しくありません' using errcode = '22023';
  end if;
  select j.id, j.partner_id, j.tenant_id into r from public.render_jobs j where j.id = p_job_id for update;
  if not found or app.render_job_status(p_job_id) <> 'queued' then
    return false;
  end if;
  insert into public.render_job_events (job_id, partner_id, tenant_id, status, error)
  values (r.id, r.partner_id, r.tenant_id, p_status, case when p_status = 'failed' then left(coalesce(p_error, '不明なエラー'), 500) end);
  return true;
end
$$;
--> statement-breakpoint
revoke execute on function app.render_job_mark(uuid, text, text) from public;
--> statement-breakpoint
grant execute on function app.render_job_mark(uuid, text, text) to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 書き出し用のサーバーからの完了の知らせを記録する（アプリが署名を確かめてから呼ぶ。文脈なし）。
-- - すでに完了・失敗の依頼なら何もしない（applied = false。同じ jobId の重複は無視）
-- - 完了：course_videos に登録（同じ版・同じ会社の動画は新しいものに差し替える。古いファイルは R2 に残す）
-- - 返す値：メールの宛先と本文に使う、依頼した人・教材の名前
-- ---------------------------------------------------------------------------
create function app.render_job_finish(p_job_id uuid, p_status text, p_duration_sec numeric, p_size_bytes bigint,
                                      p_render_seconds numeric, p_chapters jsonb, p_error text,
                                      p_sha256 text, p_voice_credit text)
returns table (applied boolean, status text, requester_email text, requester_name text, course_title text,
               version_no integer, tenant_id uuid, course_video_id uuid)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  r record;
  v_now text;
  v_video uuid;
  v_lesson text;
begin
  if p_status not in ('succeeded', 'failed') then
    raise exception '状態の種類が正しくありません' using errcode = '22023';
  end if;
  select j.*, c.slug as course_slug, c.title as course_title, cv.version_no, t.slug as tenant_slug,
         u.email as requester_email, u.name as requester_name
    into r
    from public.render_jobs j
    join public.course_versions cv on cv.id = j.course_version_id
    join public.courses c on c.id = cv.course_id
    left join public.tenants t on t.id = j.tenant_id
    left join auth.users u on u.id = j.requested_by
   where j.id = p_job_id
   for update of j;
  if not found then
    raise exception '依頼が見つかりません' using errcode = 'P0002';
  end if;
  v_now := app.render_job_status(p_job_id);
  if v_now not in ('queued', 'rendering') then
    return query select false, v_now, r.requester_email::text, r.requester_name::text, r.course_title::text,
                        r.version_no, r.tenant_id, null::uuid;
    return;
  end if;
  if p_status = 'succeeded' then
    if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception '動画のハッシュが正しくありません' using errcode = '22023';
    end if;
    v_lesson := left(r.course_slug || '-v' || r.version_no || '--' || coalesce(r.tenant_slug, 'shared'), 100);
    insert into public.course_videos (course_version_id, partner_id, tenant_id, lesson_id, storage_path, sha256,
                                      size_bytes, duration_sec, chapters, voice_credit, render_seconds, rendered_at)
    values (r.course_version_id, case when r.tenant_id is null then null else r.partner_id end, r.tenant_id, v_lesson,
            r.output_key, p_sha256, p_size_bytes, p_duration_sec, p_chapters, p_voice_credit,
            round(coalesce(p_render_seconds, 0))::integer, now())
    on conflict (course_version_id, tenant_id) do update
      set lesson_id = excluded.lesson_id, storage_path = excluded.storage_path, poster_path = null,
          sha256 = excluded.sha256, size_bytes = excluded.size_bytes, duration_sec = excluded.duration_sec,
          chapters = excluded.chapters, voice_credit = excluded.voice_credit, render_seconds = excluded.render_seconds,
          rendered_at = excluded.rendered_at, uploaded_at = now()
    returning id into v_video;
  end if;
  insert into public.render_job_events (job_id, partner_id, tenant_id, status, error, duration_sec, size_bytes,
                                        render_seconds, chapters, course_video_id)
  values (r.id, r.partner_id, r.tenant_id, p_status,
          case when p_status = 'failed' then left(coalesce(nullif(btrim(p_error), ''), '不明なエラー'), 500) end,
          p_duration_sec, p_size_bytes, p_render_seconds, p_chapters, v_video);
  return query select true, p_status, r.requester_email::text, r.requester_name::text, r.course_title::text,
                      r.version_no, r.tenant_id, v_video;
end
$$;
--> statement-breakpoint
revoke execute on function app.render_job_finish(uuid, text, numeric, bigint, numeric, jsonb, text, text, text) from public;
--> statement-breakpoint
grant execute on function app.render_job_finish(uuid, text, numeric, bigint, numeric, jsonb, text, text, text) to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 依頼の一覧（今の状態つき）。呼ぶ人の権限で動く（RLS で見える依頼だけ）
-- ---------------------------------------------------------------------------
create function app.render_jobs_list(p_version_id uuid)
returns table (job_id uuid, course_version_id uuid, tenant_id uuid, requested_by uuid, created_at timestamptz,
               status text, error text, duration_sec numeric, size_bytes bigint, render_seconds numeric,
               finished_at timestamptz)
language sql stable security invoker set search_path = ''
as $$
  select j.id, j.course_version_id, j.tenant_id, j.requested_by, j.created_at, e.status, e.error,
         e.duration_sec, e.size_bytes, e.render_seconds,
         case when e.status in ('succeeded', 'failed') then e.created_at end
    from public.render_jobs j
    join lateral (select * from public.render_job_events x where x.job_id = j.id order by x.id desc limit 1) e on true
   where p_version_id is null or j.course_version_id = p_version_id
   order by j.created_at desc
   limit 50
$$;
--> statement-breakpoint
revoke execute on function app.render_jobs_list(uuid) from public;
--> statement-breakpoint
grant execute on function app.render_jobs_list(uuid) to app_user;
--> statement-breakpoint

-- 期間の企業ごとの書き出しの回数と時間（API 使用量の画面。OEM だけが行を見られる）。
-- 書き出しが終わった日時（完了・失敗の記録）で期間に入れる
create function app.render_usage_by_tenant(p_from timestamptz, p_to timestamptz)
returns table (tenant_id uuid, renders integer, failed_renders integer, render_seconds numeric)
language sql stable security invoker set search_path = ''
as $$
  select e.tenant_id,
         count(*) filter (where e.status = 'succeeded')::integer,
         count(*) filter (where e.status = 'failed')::integer,
         coalesce(sum(e.render_seconds) filter (where e.status = 'succeeded'), 0)
    from public.render_job_events e
   where e.status in ('succeeded', 'failed') and e.created_at >= p_from and e.created_at < p_to
   group by e.tenant_id
$$;
--> statement-breakpoint
revoke execute on function app.render_usage_by_tenant(timestamptz, timestamptz) from public;
--> statement-breakpoint
grant execute on function app.render_usage_by_tenant(timestamptz, timestamptz) to app_user;
