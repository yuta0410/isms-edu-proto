-- =============================================================================
-- T09：教材生成（Claude API）の履歴と、月の生成回数の上限
--
-- - 1回の生成につき1行。始める時に「実行中」で記録し、終わったら結果（成功・失敗・形式エラー）を
--   1回だけ書き込む。それ以外の変更・削除はできない（トリガーと権限で禁止）
-- - 会社の管理者の生成は会社ごと、OEM（パートナー）の生成はパートナーごとに数える
-- - 月の上限（日本時間の月初めから）と、短時間の連続実行の制限は、始める時に DB で確かめる。
--   上限の数はアプリの環境変数から渡す（プラン・モニター期間で変わる）
-- - 見えるのは自社（OEM は自社パートナーで会社を指定しない生成）の行だけ
-- - course_version_id：この生成結果から教材の版を作った場合に、その版（任意。T14 で記録）
-- =============================================================================
create table public.ai_generations (
  id                 uuid primary key default gen_random_uuid(),
  partner_id         uuid not null references public.partners (id),
  tenant_id          uuid,
  user_id            uuid not null references auth.users (id),
  keyword            text not null check (char_length(keyword) between 1 and 200),
  model              text not null,
  status             text not null default 'running'
                     check (status in ('running', 'succeeded', 'failed', 'invalid_output')),
  attempts           smallint not null default 0 check (attempts >= 0),
  input_tokens       integer not null default 0 check (input_tokens >= 0),
  output_tokens      integer not null default 0 check (output_tokens >= 0),
  duration_ms        integer check (duration_ms >= 0),
  error              text,
  course_version_id  uuid references public.course_versions (id),
  created_at         timestamptz not null default now(),
  finished_at        timestamptz,
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id)
);
--> statement-breakpoint
create index ai_generations_scope_idx on public.ai_generations (partner_id, tenant_id, created_at);
--> statement-breakpoint

-- 結果の書き込み（実行中 → 結果）を1回だけ許す。ほかの列は変えられない。削除は禁止
create function app.ai_generations_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'ai_generations is append-only (DELETE is not allowed)' using errcode = 'insufficient_privilege';
  end if;
  if old.status <> 'running'
     or new.id <> old.id or new.partner_id <> old.partner_id
     or new.tenant_id is distinct from old.tenant_id or new.user_id <> old.user_id
     or new.keyword <> old.keyword or new.created_at <> old.created_at then
    raise exception 'ai_generations: only the result of a running generation can be written once'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
--> statement-breakpoint
create trigger ai_generations_guard before update or delete on public.ai_generations
  for each row execute function app.ai_generations_guard();
--> statement-breakpoint
revoke insert, update, delete on public.ai_generations from app_user;
--> statement-breakpoint
alter table public.ai_generations enable row level security;
--> statement-breakpoint
alter table public.ai_generations force row level security;
--> statement-breakpoint
create policy ai_generations_tenant_select on public.ai_generations for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy ai_generations_partner_select on public.ai_generations for select to app_user
  using (tenant_id is null and partner_id = (select app.active_partner_id()));
--> statement-breakpoint

-- 今月（日本時間）の生成回数。失敗（API の障害など）は数えない
create function app.ai_generations_this_month(p_partner_id uuid, p_tenant_id uuid) returns integer
language sql stable security definer set search_path = ''
as $$
  select count(*)::integer from public.ai_generations g
   where g.partner_id = p_partner_id and g.tenant_id is not distinct from p_tenant_id
     and g.status <> 'failed'
     and g.created_at >= (date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')
$$;
--> statement-breakpoint

-- 生成を始める。会社の管理者（閲覧のみは不可）か OEM だけ。
-- 月の上限・同じ人の短時間の連続実行・同時実行を確かめ、実行中の行を作ってその ID を返す
create function app.start_ai_generation(p_keyword text, p_model text, p_monthly_limit integer,
                                        p_burst_limit integer, p_burst_minutes integer)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.active_tenant_id();
  v_partner uuid;
  v_used integer;
  v_id uuid;
begin
  if v_user is null then
    raise exception 'ログインが必要です' using errcode = '42501';
  end if;
  if v_tenant is not null then
    if not app.can_edit_tenant() then
      raise exception '閲覧のみの権限では教材を生成できません' using errcode = '42501';
    end if;
    select t.partner_id into v_partner from public.tenants t where t.id = v_tenant;
  else
    v_partner := app.active_partner_id();
    if v_partner is null then
      raise exception '教材を生成できる権限がありません' using errcode = '42501';
    end if;
  end if;

  -- 同じ会社（OEM はパートナー）の生成は1つずつ確かめる
  perform pg_advisory_xact_lock(hashtext('isms.ai:' || coalesce(v_tenant, v_partner)::text));

  v_used := app.ai_generations_this_month(v_partner, v_tenant);
  if v_used >= p_monthly_limit then
    raise exception '今月の生成回数の上限（% 回）に達しました。来月まで生成できません', p_monthly_limit
      using errcode = 'P0001', hint = 'monthly_limit';
  end if;
  if (select count(*) from public.ai_generations g
       where g.user_id = v_user and g.created_at > now() - make_interval(mins => p_burst_minutes)) >= p_burst_limit then
    raise exception '短い時間に続けて生成しています。% 分ほど待ってからやり直してください', p_burst_minutes
      using errcode = 'P0001', hint = 'rate_limit';
  end if;
  if exists (select 1 from public.ai_generations g
              where g.partner_id = v_partner and g.tenant_id is not distinct from v_tenant
                and g.status = 'running' and g.created_at > now() - interval '5 minutes') then
    raise exception 'ほかの生成が実行中です。終わってからやり直してください'
      using errcode = 'P0001', hint = 'busy';
  end if;

  insert into public.ai_generations (partner_id, tenant_id, user_id, keyword, model)
  values (v_partner, v_tenant, v_user, left(btrim(p_keyword), 200), p_model)
  returning id into v_id;
  return v_id;
end
$$;
--> statement-breakpoint

-- 結果を書き込む（始めた本人の、実行中の行だけ）
create function app.finish_ai_generation(p_id uuid, p_status text, p_model text, p_attempts integer,
                                         p_input_tokens integer, p_output_tokens integer, p_duration_ms integer,
                                         p_error text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if p_status not in ('succeeded', 'failed', 'invalid_output') then
    raise exception '結果の種類が正しくありません' using errcode = '22023';
  end if;
  update public.ai_generations g
     set status = p_status, model = coalesce(nullif(p_model, ''), g.model),
         attempts = least(greatest(p_attempts, 0), 32767),
         input_tokens = greatest(p_input_tokens, 0), output_tokens = greatest(p_output_tokens, 0),
         duration_ms = greatest(p_duration_ms, 0), error = left(p_error, 500), finished_at = now()
   where g.id = p_id and g.user_id = app.current_user_id() and g.status = 'running';
  return found;
end
$$;
--> statement-breakpoint
revoke execute on function app.ai_generations_this_month(uuid, uuid),
  app.start_ai_generation(text, text, integer, integer, integer),
  app.finish_ai_generation(uuid, text, text, integer, integer, integer, integer, text) from public;
--> statement-breakpoint
grant execute on function app.ai_generations_this_month(uuid, uuid),
  app.start_ai_generation(text, text, integer, integer, integer),
  app.finish_ai_generation(uuid, text, text, integer, integer, integer, integer, text) to app_user;
