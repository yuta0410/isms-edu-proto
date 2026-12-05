-- =============================================================================
-- 契約プランによる機能のオン・オフと月の上限（docs/plans.md）
--
-- - plans：プラン（運営が決める。今は「モニター」だけ）。料金はここに持たない（料金が決まってから考える）
-- - plan_features：プランごとに、使える機能と月の上限（null は上限なし）
--     deck_generate    教材の生成（AI）
--     deck_customize   標準教材への自社規定の差し込み（AI）。回数は deck_generate の上限に合わせて数える
--                      （どちらも ai_generations の kind = 'deck'。これまでと同じ数え方）
--     policy_extract   社内規定の読み取り（AI。ルールの抽出と本文の書き起こし）。回数は規定の登録の件数
--     video_lesson     動画での受講（配信を「動画」にできる）
-- - tenants.plan_code：企業のプラン（plans への参照）。これまでの light / standard / premium の決まりはやめ、
--   今ある企業はすべて「モニター」にする
-- - 確かめるのはサーバー（DB の関数・トリガー）：
--     教材の生成      app.start_ai_generation（機能と月の上限。これまでアプリが渡していた上限は、会社ではプランの値を使う）
--     規定の登録      policies への追加のトリガー（機能と月の件数）
--     動画での配信    deliveries のトリガー（機能）
-- - 見られるのはログインした管理者（会社・OEM。プランの名前と中身は秘密ではない）。書けるのは DB の所有者（運営）だけ
-- =============================================================================
create table public.plans (
  code        text primary key check (code ~ '^[a-z][a-z0-9_-]{1,39}$'),
  name        text not null check (char_length(name) between 1 and 60),
  description text check (char_length(description) <= 400),
  sort_order  smallint not null default 0,
  created_at  timestamptz not null default now()
);
--> statement-breakpoint
create table public.plan_features (
  plan_code     text not null references public.plans (code) on delete cascade,
  feature       text not null check (feature in ('deck_generate', 'deck_customize', 'policy_extract', 'video_lesson')),
  enabled       boolean not null default false,
  monthly_limit integer check (monthly_limit >= 0),
  primary key (plan_code, feature),
  -- 回数を数えない機能には上限を付けない（付けても使われないので、誤解を防ぐ）
  check (monthly_limit is null or feature in ('deck_generate', 'policy_extract'))
);
--> statement-breakpoint
insert into public.plans (code, name, description, sort_order)
values ('monitor', 'モニター', 'モニター期間の企業向け。すべての機能を使える（教材の生成は月100回まで）', 1);
--> statement-breakpoint
insert into public.plan_features (plan_code, feature, enabled, monthly_limit) values
  ('monitor', 'deck_generate', true, 100),
  ('monitor', 'deck_customize', true, null),
  ('monitor', 'policy_extract', true, 10),
  ('monitor', 'video_lesson', true, null);
--> statement-breakpoint

alter table public.plans enable row level security;
--> statement-breakpoint
alter table public.plans force row level security;
--> statement-breakpoint
alter table public.plan_features enable row level security;
--> statement-breakpoint
alter table public.plan_features force row level security;
--> statement-breakpoint
revoke all on public.plans, public.plan_features from app_user;
--> statement-breakpoint
grant select on public.plans, public.plan_features to app_user;
--> statement-breakpoint
create policy plans_select on public.plans for select to app_user using ((select app.current_user_id()) is not null);
--> statement-breakpoint
create policy plan_features_select on public.plan_features for select to app_user using ((select app.current_user_id()) is not null);
--> statement-breakpoint

-- 企業のプラン：今ある企業はすべてモニターに。これまでの決まり（light / standard / premium）をやめて plans を参照する
alter table public.tenants drop constraint tenants_plan_code_check;
--> statement-breakpoint
update public.tenants set plan_code = 'monitor';
--> statement-breakpoint
alter table public.tenants alter column plan_code set default 'monitor';
--> statement-breakpoint
alter table public.tenants add constraint tenants_plan_code_fkey foreign key (plan_code) references public.plans (code);
--> statement-breakpoint

-- 企業のプランで、その機能が使えるか・月の上限（関数・トリガーの中だけで使う）。プランにない機能は使えない
create function app.plan_feature(p_tenant_id uuid, p_feature text)
returns table (enabled boolean, monthly_limit integer, plan_name text)
language sql stable security definer set search_path = ''
as $$
  select coalesce(f.enabled, false), f.monthly_limit, p.name
    from public.tenants t
    join public.plans p on p.code = t.plan_code
    left join public.plan_features f on f.plan_code = t.plan_code and f.feature = p_feature
   where t.id = p_tenant_id
$$;
--> statement-breakpoint
revoke execute on function app.plan_feature(uuid, text) from public;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 教材の生成：機能（生成・差し込み）と月の上限をプランで確かめる。
-- p_monthly_limit は OEM・運営（会社なし）の生成にだけ使う（会社はプランの値）
-- ---------------------------------------------------------------------------
create function app.start_ai_generation(p_keyword text, p_model text, p_monthly_limit integer,
                                        p_burst_limit integer, p_burst_minutes integer, p_feature text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.active_tenant_id();
  v_partner uuid;
  v_used integer;
  v_limit integer := p_monthly_limit;
  v_id uuid;
  f record;
begin
  if p_feature is null or p_feature not in ('deck_generate', 'deck_customize') then
    raise exception '機能の種類が正しくありません' using errcode = '22023';
  end if;
  if v_user is null then
    raise exception 'ログインが必要です' using errcode = '42501';
  end if;
  if v_tenant is not null then
    if not app.can_edit_tenant() then
      raise exception '閲覧のみの権限では教材を生成できません' using errcode = '42501';
    end if;
    select t.partner_id into v_partner from public.tenants t where t.id = v_tenant;
    select * into f from app.plan_feature(v_tenant, p_feature);
    if not coalesce(f.enabled, false) then
      raise exception 'ご契約のプラン（%）では、この機能は使えません', coalesce(f.plan_name, '不明')
        using errcode = '42501', hint = 'plan_feature';
    end if;
    -- 回数の上限は「教材の生成」の値（差し込みも同じ回数に数える）
    select pf.monthly_limit into v_limit from app.plan_feature(v_tenant, 'deck_generate') pf;
  else
    v_partner := app.active_partner_id();
    if v_partner is null then
      raise exception '教材を生成できる権限がありません' using errcode = '42501';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('isms.ai:' || coalesce(v_tenant, v_partner)::text));

  v_used := app.ai_generations_this_month(v_partner, v_tenant);
  if v_limit is not null and v_used >= v_limit then
    raise exception '今月の生成回数の上限（% 回）に達しました。来月まで生成できません', v_limit
      using errcode = 'P0001', hint = 'monthly_limit';
  end if;
  if (select count(*) from public.ai_generations g
       where g.user_id = v_user and g.kind = 'deck'
         and g.created_at > now() - make_interval(mins => p_burst_minutes)) >= p_burst_limit then
    raise exception '短い時間に続けて生成しています。% 分ほど待ってからやり直してください', p_burst_minutes
      using errcode = 'P0001', hint = 'rate_limit';
  end if;
  if exists (select 1 from public.ai_generations g
              where g.partner_id = v_partner and g.tenant_id is not distinct from v_tenant and g.kind = 'deck'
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
revoke execute on function app.start_ai_generation(text, text, integer, integer, integer, text) from public;
--> statement-breakpoint
grant execute on function app.start_ai_generation(text, text, integer, integer, integer, text) to app_user;
--> statement-breakpoint
-- これまでの呼び方（機能の指定なし）は「教材の生成」として扱う（新しいアプリに入れ替わるまでの間のため）
create or replace function app.start_ai_generation(p_keyword text, p_model text, p_monthly_limit integer,
                                                   p_burst_limit integer, p_burst_minutes integer)
returns uuid
language sql volatile security definer set search_path = ''
as $$
  select app.start_ai_generation(p_keyword, p_model, p_monthly_limit, p_burst_limit, p_burst_minutes, 'deck_generate')
$$;
--> statement-breakpoint

-- 会社の今月の生成回数と、プランの上限（画面の表示用。数え方は上限の確認と同じ）。会社として使っているときだけ
create function app.my_plan_usage()
returns table (plan_code text, plan_name text, feature text, enabled boolean, monthly_limit integer, used integer)
language sql stable security definer set search_path = ''
as $$
  select p.code, p.name, f.feature, f.enabled, f.monthly_limit,
         case f.feature
           when 'deck_generate' then app.ai_generations_this_month(t.partner_id, t.id)
           when 'policy_extract' then (select count(*)::integer from public.policies po
                                        where po.tenant_id = t.id
                                          and po.uploaded_at >= (date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'))
         end
    from public.tenants t
    join public.plans p on p.code = t.plan_code
    join public.plan_features f on f.plan_code = p.code
   where t.id = app.active_tenant_id()
   order by f.feature
$$;
--> statement-breakpoint
revoke execute on function app.my_plan_usage() from public;
--> statement-breakpoint
grant execute on function app.my_plan_usage() to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 社内規定の登録（＝ AI での読み取り）：機能と月の件数をプランで確かめる
-- ---------------------------------------------------------------------------
create function app.policies_plan_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  f record;
  v_used integer;
begin
  select * into f from app.plan_feature(new.tenant_id, 'policy_extract');
  if not coalesce(f.enabled, false) then
    raise exception 'ご契約のプラン（%）では、社内規定の読み取りは使えません', coalesce(f.plan_name, '不明')
      using errcode = '42501', hint = 'plan_feature';
  end if;
  if f.monthly_limit is not null then
    perform pg_advisory_xact_lock(hashtext('isms.policy:' || new.tenant_id::text));
    select count(*) into v_used from public.policies po
     where po.tenant_id = new.tenant_id
       and po.uploaded_at >= (date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo');
    if v_used >= f.monthly_limit then
      raise exception '今月の規定の登録は上限（%件）に達しました', f.monthly_limit
        using errcode = 'P0001', hint = 'monthly_limit';
    end if;
  end if;
  return new;
end
$$;
--> statement-breakpoint
create trigger policies_plan_check before insert on public.policies
  for each row execute function app.policies_plan_check();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 動画での配信：機能をプランで確かめる（0014 の確認に足す）
-- ---------------------------------------------------------------------------
create or replace function app.deliveries_mode_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  f record;
begin
  if new.learning_mode = 'video' then
    select * into f from app.plan_feature(new.tenant_id, 'video_lesson');
    if not coalesce(f.enabled, false) then
      raise exception 'ご契約のプラン（%）では、動画での受講は使えません', coalesce(f.plan_name, '不明')
        using errcode = '42501', hint = 'plan_feature';
    end if;
    if app.video_for(new.course_version_id, new.tenant_id) is null then
      raise exception 'この教材には動画がまだありません（動画で受講する配信にはできません）' using errcode = '22023';
    end if;
  end if;
  return new;
end
$$;
