-- =============================================================================
-- 動画の書き出し：サーバーが混んでいる（429）ときの「順番待ち」と、自動の依頼し直し
--
-- - サーバーが 429（同時に書き出せる上限）を返したら、失敗にせず「待ち」のまま、順番待ちの記録を足す
--   （attempt：何回目の順番待ちか・retry_at：次に依頼し直す時刻・payload：サーバーに送る本文。最初の1回だけ持つ）
-- - 依頼し直すのは、時刻を過ぎた順番待ちを app.render_jobs_claim_due で取り出したアプリ（定期実行と、管理画面の読み直し）。
--   取り出すときに「依頼し直しています」の記録を足して、ほかの呼び出しと二重に送らない（lease の時刻を過ぎたらまた取り出せる）
-- - 順番待ちが上限（アプリの設定。既定10回）を超えたら「失敗」にする
-- - どちらの表も追記のみのまま（記録を足すだけ）
-- =============================================================================
alter table public.render_job_events add column attempt smallint check (attempt between 1 and 100);
--> statement-breakpoint
alter table public.render_job_events add column retry_at timestamptz;
--> statement-breakpoint
alter table public.render_job_events add column payload jsonb check (payload is null or jsonb_typeof(payload) = 'object');
--> statement-breakpoint
alter table public.render_job_events add constraint render_job_events_retry_check
  check ((attempt is null and retry_at is null) or (status = 'queued' and attempt is not null and retry_at is not null));
--> statement-breakpoint
create index render_job_events_due_idx on public.render_job_events (retry_at) where retry_at is not null;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- サーバーが混んでいた（429）：順番待ちにする。上限を超えたら失敗にする。
-- p_payload はサーバーに送る本文（最初の順番待ちのときだけ保存する）
-- ---------------------------------------------------------------------------
create function app.render_job_defer(p_job_id uuid, p_retry_seconds integer, p_max_attempts integer, p_payload jsonb)
returns table (status text, attempt integer, retry_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  r record;
  v_now text;
  v_n integer;
  v_at timestamptz;
begin
  select j.id, j.partner_id, j.tenant_id into r from public.render_jobs j where j.id = p_job_id for update;
  if not found then
    raise exception '依頼が見つかりません' using errcode = 'P0002';
  end if;
  v_now := app.render_job_status(p_job_id);
  select coalesce(max(e.attempt), 0) into v_n from public.render_job_events e where e.job_id = p_job_id;
  if v_now <> 'queued' then
    return query select v_now, v_n, null::timestamptz;
    return;
  end if;
  if v_n + 1 > greatest(coalesce(p_max_attempts, 10), 1) then
    insert into public.render_job_events (job_id, partner_id, tenant_id, status, error)
    values (r.id, r.partner_id, r.tenant_id, 'failed',
            '書き出し用のサーバーが混み合っていて、' || v_n || '回依頼し直しても受け付けられませんでした。時間をおいてもう一度依頼してください');
    return query select 'failed'::text, v_n, null::timestamptz;
    return;
  end if;
  v_at := now() + make_interval(secs => least(greatest(coalesce(p_retry_seconds, 120), 0), 3600));
  insert into public.render_job_events (job_id, partner_id, tenant_id, status, error, attempt, retry_at, payload)
  values (r.id, r.partner_id, r.tenant_id, 'queued', '順番待ち（書き出し用のサーバーが混み合っています）', v_n + 1, v_at,
          case when v_n = 0 then p_payload end);
  return query select 'queued'::text, v_n + 1, v_at;
end
$$;
--> statement-breakpoint
revoke execute on function app.render_job_defer(uuid, integer, integer, jsonb) from public;
--> statement-breakpoint
grant execute on function app.render_job_defer(uuid, integer, integer, jsonb) to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 依頼し直す時刻を過ぎた順番待ちを取り出す（アプリだけが呼ぶ。文脈なしでも呼べる）。
-- 取り出した依頼には「依頼し直しています」の記録を足し、p_lease_seconds のあいだは二重に取り出さない
-- ---------------------------------------------------------------------------
create function app.render_jobs_claim_due(p_limit integer, p_lease_seconds integer)
returns table (job_id uuid, attempt integer, payload jsonb)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  j record;
begin
  for j in
    select x.id, x.partner_id, x.tenant_id, last.attempt
      from public.render_jobs x
      join lateral (select e.status, e.attempt, e.retry_at from public.render_job_events e
                     where e.job_id = x.id order by e.id desc limit 1) last on true
     where last.status = 'queued' and last.retry_at is not null and last.retry_at <= now()
     order by last.retry_at
     limit least(greatest(coalesce(p_limit, 3), 1), 20)
       for update of x skip locked
  loop
    insert into public.render_job_events (job_id, partner_id, tenant_id, status, error, attempt, retry_at)
    values (j.id, j.partner_id, j.tenant_id, 'queued', '順番待ち（依頼し直しています）', j.attempt,
            now() + make_interval(secs => least(greatest(coalesce(p_lease_seconds, 120), 30), 3600)));
    return query
      select j.id, j.attempt::integer,
             (select e.payload from public.render_job_events e
               where e.job_id = j.id and e.payload is not null order by e.id limit 1);
  end loop;
end
$$;
--> statement-breakpoint
revoke execute on function app.render_jobs_claim_due(integer, integer) from public;
--> statement-breakpoint
grant execute on function app.render_jobs_claim_due(integer, integer) to app_user;
--> statement-breakpoint

-- 依頼の一覧に、順番待ちの回数と次に依頼し直す時刻を足す（返す列が変わるので作り直す）
drop function app.render_jobs_list(uuid);
--> statement-breakpoint
create function app.render_jobs_list(p_version_id uuid)
returns table (job_id uuid, course_version_id uuid, tenant_id uuid, requested_by uuid, created_at timestamptz,
               status text, error text, duration_sec numeric, size_bytes bigint, render_seconds numeric,
               finished_at timestamptz, attempt integer, retry_at timestamptz)
language sql stable security invoker set search_path = ''
as $$
  select j.id, j.course_version_id, j.tenant_id, j.requested_by, j.created_at, e.status, e.error,
         e.duration_sec, e.size_bytes, e.render_seconds,
         case when e.status in ('succeeded', 'failed') then e.created_at end,
         e.attempt, e.retry_at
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
