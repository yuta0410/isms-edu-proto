-- =============================================================================
-- Claude API の使用量（呼び出しごとの記録）と、期間ごとの集計
--
-- - Claude API を1回呼ぶたびに1行（教材の生成の作り直し・規定の読み取りの2つの呼び出しも、それぞれ1行）
-- - 追記のみ（変更・削除はトリガーで禁止。モニター終了時の削除コマンドだけが1つのトランザクションの中で外す）
-- - プロンプトや AI の返答の中身は記録しない（件数・トークン数・料金の見込み・エラーの種類だけ）
-- - tenant_id が空の行は「運営」（OEM・運営の操作。標準教材の作成など）
-- - 見られるのは、パートナーの利用者（OEM）が自分のパートナーの行だけ。会社の管理者には見せない
--   （会社の管理者には、月の生成回数と上限だけを ai_generations から出す）
-- - 月の生成回数の上限は、これまでどおり ai_generations（1回の生成につき1行）で数える。
--   1回の生成は作り直しで複数の呼び出しになるため、ここ（呼び出しごと）では数えない。generation_id でつながる
-- - cost_usd：記録した時点の単価（lib/ai/pricing.ts）で計算した見込み。円は画面で為替をかけて出す
-- =============================================================================
create table public.ai_api_calls (
  id                 uuid primary key default gen_random_uuid(),
  created_at         timestamptz not null default now(),
  partner_id         uuid not null references public.partners (id),
  tenant_id          uuid,
  user_id            uuid references auth.users (id),
  feature            text not null
                     check (feature in ('deck_generate', 'deck_customize', 'standard_deck', 'policy_extract', 'policy_transcribe')),
  generation_id      uuid references public.ai_generations (id),
  attempt            smallint not null default 1 check (attempt between 1 and 20),
  requested_model    text not null check (char_length(requested_model) between 1 and 100),
  model              text not null check (char_length(model) between 1 and 100),
  fallback_count     smallint not null default 0 check (fallback_count between 0 and 20),
  status             text not null check (status in ('succeeded', 'invalid_output', 'refused', 'failed')),
  error_code         text check (char_length(error_code) <= 40),
  input_tokens       integer not null default 0 check (input_tokens >= 0),
  output_tokens      integer not null default 0 check (output_tokens >= 0),
  cache_read_tokens  integer not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens integer not null default 0 check (cache_write_tokens >= 0),
  duration_ms        integer check (duration_ms >= 0),
  cost_usd           numeric(12, 6) not null default 0 check (cost_usd >= 0),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  check (feature <> 'standard_deck' or tenant_id is null)
);
--> statement-breakpoint
create index ai_api_calls_scope_idx on public.ai_api_calls (partner_id, created_at);
--> statement-breakpoint
create index ai_api_calls_tenant_idx on public.ai_api_calls (tenant_id, created_at);
--> statement-breakpoint
create index ai_api_calls_generation_idx on public.ai_api_calls (generation_id);
--> statement-breakpoint

create function app.ai_api_calls_append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'ai_api_calls is append-only (% is not allowed)', tg_op using errcode = 'insufficient_privilege';
end
$$;
--> statement-breakpoint
create trigger ai_api_calls_append_only before update or delete on public.ai_api_calls
  for each row execute function app.ai_api_calls_append_only();
--> statement-breakpoint
revoke insert, update, delete on public.ai_api_calls from app_user;
--> statement-breakpoint
grant select on public.ai_api_calls to app_user;
--> statement-breakpoint
alter table public.ai_api_calls enable row level security;
--> statement-breakpoint
alter table public.ai_api_calls force row level security;
--> statement-breakpoint
-- パートナーの利用者（OEM）として使っているときだけ、自分のパートナーの行（各社と運営の分）が見える
create policy ai_api_calls_partner_select on public.ai_api_calls for select to app_user
  using (partner_id = (select app.active_partner_id()));
--> statement-breakpoint

-- 呼び出しを1行記録する（アプリから）。会社・パートナー・操作した人はログイン中の文脈から決める
create function app.record_ai_call(p_feature text, p_generation_id uuid, p_attempt integer,
                                   p_requested_model text, p_model text, p_fallback_count integer,
                                   p_status text, p_error_code text,
                                   p_input_tokens integer, p_output_tokens integer,
                                   p_cache_read_tokens integer, p_cache_write_tokens integer,
                                   p_duration_ms integer, p_cost_usd numeric)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.active_tenant_id();
  v_partner uuid;
  v_id uuid;
begin
  if p_feature not in ('deck_generate', 'deck_customize', 'policy_extract', 'policy_transcribe') then
    raise exception '機能の種類が正しくありません' using errcode = '22023';
  end if;
  if p_status not in ('succeeded', 'invalid_output', 'refused', 'failed') then
    raise exception '結果の種類が正しくありません' using errcode = '22023';
  end if;
  if v_user is null then
    raise exception 'ログインが必要です' using errcode = '42501';
  end if;
  if v_tenant is not null then
    if not app.can_edit_tenant() then
      raise exception '記録する権限がありません' using errcode = '42501';
    end if;
    select t.partner_id into v_partner from public.tenants t where t.id = v_tenant;
  else
    v_partner := app.active_partner_id();
    if v_partner is null then
      raise exception '記録する権限がありません' using errcode = '42501';
    end if;
  end if;
  -- 生成の記録とつなぐときは、同じ会社（運営はパートナー）の、本人が始めた生成だけ
  if p_generation_id is not null and not exists (
       select 1 from public.ai_generations g
        where g.id = p_generation_id and g.partner_id = v_partner
          and g.tenant_id is not distinct from v_tenant and g.user_id = v_user) then
    raise exception '生成の記録が見つかりません' using errcode = '42501';
  end if;
  insert into public.ai_api_calls (partner_id, tenant_id, user_id, feature, generation_id, attempt,
                                   requested_model, model, fallback_count, status, error_code,
                                   input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
                                   duration_ms, cost_usd)
  values (v_partner, v_tenant, v_user, p_feature, p_generation_id, least(greatest(coalesce(p_attempt, 1), 1), 20),
          left(coalesce(nullif(btrim(p_requested_model), ''), 'unknown'), 100),
          left(coalesce(nullif(btrim(p_model), ''), nullif(btrim(p_requested_model), ''), 'unknown'), 100),
          least(greatest(coalesce(p_fallback_count, 0), 0), 20), p_status, left(p_error_code, 40),
          greatest(coalesce(p_input_tokens, 0), 0), greatest(coalesce(p_output_tokens, 0), 0),
          greatest(coalesce(p_cache_read_tokens, 0), 0), greatest(coalesce(p_cache_write_tokens, 0), 0),
          greatest(coalesce(p_duration_ms, 0), 0), greatest(coalesce(p_cost_usd, 0), 0))
  returning id into v_id;
  return v_id;
end
$$;
--> statement-breakpoint
revoke execute on function app.record_ai_call(text, uuid, integer, text, text, integer, text, text,
  integer, integer, integer, integer, integer, numeric) from public;
--> statement-breakpoint
grant execute on function app.record_ai_call(text, uuid, integer, text, text, integer, text, text,
  integer, integer, integer, integer, integer, numeric) to app_user;
--> statement-breakpoint

-- 期間の企業ごとの集計（呼び出す人の権限で動くので、RLS で見える行だけが入る）。
-- パートナーの会社は使用が0件でも1行出し、運営（会社なし）の分は tenant_id が空の1行にまとめる。
-- generations：教材の生成の回数（作り直しを含めて1回。呼び出しの記録の generation_id の数）
create function app.ai_usage_by_tenant(p_from timestamptz, p_to timestamptz)
returns table (tenant_id uuid, tenant_slug text, tenant_name text, generations integer, calls integer, failed_calls integer,
               retries integer, fallbacks integer, input_tokens bigint, output_tokens bigint,
               cache_read_tokens bigint, cache_write_tokens bigint, cost_usd numeric)
language sql stable security invoker set search_path = ''
as $$
  with c as (
    select * from public.ai_api_calls a
     where a.partner_id = (select app.active_partner_id())
       and a.created_at >= p_from and a.created_at < p_to
  ), agg as (
    select c.tenant_id,
           count(distinct c.generation_id) filter (where c.feature in ('deck_generate', 'deck_customize', 'standard_deck'))::integer as generations,
           count(*)::integer as calls,
           count(*) filter (where c.status in ('failed', 'refused'))::integer as failed_calls,
           count(*) filter (where c.attempt > 1)::integer as retries,
           coalesce(sum(c.fallback_count), 0)::integer as fallbacks,
           coalesce(sum(c.input_tokens), 0)::bigint as input_tokens,
           coalesce(sum(c.output_tokens), 0)::bigint as output_tokens,
           coalesce(sum(c.cache_read_tokens), 0)::bigint as cache_read_tokens,
           coalesce(sum(c.cache_write_tokens), 0)::bigint as cache_write_tokens,
           coalesce(sum(c.cost_usd), 0)::numeric as cost_usd
      from c group by c.tenant_id
  )
  select t.id, t.slug, t.display_name, coalesce(a.generations, 0), coalesce(a.calls, 0), coalesce(a.failed_calls, 0), coalesce(a.retries, 0),
         coalesce(a.fallbacks, 0), coalesce(a.input_tokens, 0), coalesce(a.output_tokens, 0),
         coalesce(a.cache_read_tokens, 0), coalesce(a.cache_write_tokens, 0), coalesce(a.cost_usd, 0)
    from public.tenants t left join agg a on a.tenant_id = t.id
   where t.partner_id = (select app.active_partner_id()) and t.status <> 'deleted'
  union all
  select null, null, null, coalesce(a.generations, 0), coalesce(a.calls, 0), coalesce(a.failed_calls, 0), coalesce(a.retries, 0),
         coalesce(a.fallbacks, 0), coalesce(a.input_tokens, 0), coalesce(a.output_tokens, 0),
         coalesce(a.cache_read_tokens, 0), coalesce(a.cache_write_tokens, 0), coalesce(a.cost_usd, 0)
    from (select 1) one left join agg a on a.tenant_id is null
   where (select app.active_partner_id()) is not null
$$;
--> statement-breakpoint

-- 1社（p_tenant_id が空なら運営）の内訳。dimension は feature（機能）・model（モデル）・day（日本時間の日付）
create function app.ai_usage_breakdown(p_tenant_id uuid, p_from timestamptz, p_to timestamptz)
returns table (dimension text, key text, calls integer, input_tokens bigint, output_tokens bigint,
               cache_read_tokens bigint, cache_write_tokens bigint, cost_usd numeric)
language sql stable security invoker set search_path = ''
as $$
  with c as (
    select a.*, to_char(a.created_at at time zone 'Asia/Tokyo', 'YYYY-MM-DD') as day
      from public.ai_api_calls a
     where a.partner_id = (select app.active_partner_id())
       and a.tenant_id is not distinct from p_tenant_id
       and a.created_at >= p_from and a.created_at < p_to
  )
  select d.dimension, d.key, count(*)::integer, sum(c.input_tokens)::bigint, sum(c.output_tokens)::bigint,
         sum(c.cache_read_tokens)::bigint, sum(c.cache_write_tokens)::bigint, sum(c.cost_usd)::numeric
    from c
    cross join lateral (values ('feature', c.feature), ('model', c.model), ('day', c.day)) as d(dimension, key)
   group by d.dimension, d.key
   order by d.dimension, d.key
$$;
--> statement-breakpoint
revoke execute on function app.ai_usage_by_tenant(timestamptz, timestamptz),
  app.ai_usage_breakdown(uuid, timestamptz, timestamptz) from public;
--> statement-breakpoint
grant execute on function app.ai_usage_by_tenant(timestamptz, timestamptz),
  app.ai_usage_breakdown(uuid, timestamptz, timestamptz) to app_user;
