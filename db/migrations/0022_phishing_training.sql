-- =============================================================================
-- 0022 標的型攻撃メール訓練（docs/phishing-training.md）
--
-- 会社の管理者が、自社の受講者に訓練メールを送り、リンクを開いた・報告したを記録して集計する。
-- だますことではなく、気づく力を育てるための訓練。
--
-- - phishing_campaigns：訓練（件名・本文・見分けるポイント・報告の受付方法の案内）。下書きの間だけ管理者が直せる
-- - phishing_targets：訓練ごとの宛先（自社の登録済みの受講者だけ。受講者ごとの鍵のハッシュ・送信の結果・開いた・報告）
-- - phishing_events：記録（送った・送れなかった・開いた・報告リンクを押した・管理者が報告済みにした／取り消した）。追記のみ
-- - 送り先を決める・送った結果を残す・報告済みの記録は、DB の関数だけで行う（app_user は宛先と記録を直接書けない）
--   送り先は自社の有効な受講者で、メールアドレスがある人だけ（他社・任意のアドレスには送れない）
-- - 訓練用リンクの先（ログインなし）は、鍵のハッシュで app.phishing_open を呼ぶだけ。返すのは種明かしに使う中身だけ
-- - 見られるのは自社の管理者だけ。OEM は会社ごとの集計（app.phishing_by_tenant。5人未満の会社は数を出さない）だけ
-- - 契約プランの機能 phishing_training（モニターは使える）。AI の文面の生成は ai_api_calls の phishing_mail
-- - 送ったメールは mail_logs（kind = 'phishing'）にも残し、1日の送信の上限に数える
-- =============================================================================

-- 契約プランの機能
alter table public.plan_features drop constraint plan_features_feature_check;
--> statement-breakpoint
alter table public.plan_features add constraint plan_features_feature_check
  check (feature in ('deck_generate', 'deck_customize', 'policy_extract', 'video_lesson', 'video_generate', 'phishing_training'));
--> statement-breakpoint
insert into public.plan_features (plan_code, feature, enabled, monthly_limit) values ('monitor', 'phishing_training', true, null)
  on conflict (plan_code, feature) do nothing;
--> statement-breakpoint

-- AI の使用量（訓練メールの文面の生成）
alter table public.ai_api_calls drop constraint ai_api_calls_feature_check;
--> statement-breakpoint
alter table public.ai_api_calls add constraint ai_api_calls_feature_check
  check (feature in ('deck_generate', 'deck_customize', 'standard_deck', 'policy_extract', 'policy_transcribe', 'phishing_mail'));
--> statement-breakpoint
create or replace function app.record_ai_call(p_feature text, p_generation_id uuid, p_attempt integer,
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
  if p_feature not in ('deck_generate', 'deck_customize', 'policy_extract', 'policy_transcribe', 'phishing_mail') then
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
    -- 訓練メールは会社の管理者だけが作る
    if p_feature = 'phishing_mail' then
      raise exception '記録する権限がありません' using errcode = '42501';
    end if;
    v_partner := app.active_partner_id();
    if v_partner is null then
      raise exception '記録する権限がありません' using errcode = '42501';
    end if;
  end if;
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

-- 送信履歴：訓練メールも残す（1日の送信の上限に数える）
alter table public.mail_logs drop constraint mail_logs_kind_check;
--> statement-breakpoint
alter table public.mail_logs add constraint mail_logs_kind_check
  check (kind in ('delivery', 'auto_reminder', 'manual_reminder', 'link_request', 'phishing'));
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 表
-- ---------------------------------------------------------------------------
create table public.phishing_campaigns (
  id            uuid primary key default gen_random_uuid(),
  partner_id    uuid not null,
  tenant_id     uuid not null,
  title         text not null check (char_length(btrim(title)) between 1 and 80),
  theme         text not null check (char_length(btrim(theme)) between 1 and 80),
  difficulty    text not null check (difficulty in ('easy', 'normal', 'hard')),
  sender_kind   text not null check (sender_kind in ('internal', 'partner', 'public')),
  -- 差出人の表示名（実在の名前は使わない。送るときは「（訓練）」を付ける）
  sender_name   text not null check (char_length(btrim(sender_name)) between 1 and 30 and sender_name !~ '[@<>"]'),
  subject       text not null check (char_length(btrim(subject)) between 1 and 120),
  -- 本文。訓練用リンクの差し込み位置 {{訓練リンク}} を必ず1つ含む（報告の案内は送るときに末尾へ必ず付ける）
  body          text not null check (char_length(body) between 1 and 4000
                                     and (char_length(body) - char_length(replace(body, '{{訓練リンク}}', ''))) = char_length('{{訓練リンク}}')),
  -- 種明かしのページに出す、見分けるポイント（1〜6個）
  hints         jsonb not null default '[]'::jsonb check (jsonb_typeof(hints) = 'array' and jsonb_array_length(hints) <= 6),
  -- 報告の受付方法の案内（社内のいつもの窓口など。管理者が自由に書く）
  report_guide  text check (char_length(report_guide) <= 600),
  source        text not null default 'manual' check (source in ('ai', 'manual')),
  status        text not null default 'draft' check (status in ('draft', 'sent')),
  created_by    uuid references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  sent_at       timestamptz,
  sent_by       uuid references auth.users (id) on delete set null,
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  unique (tenant_id, id),
  check ((status = 'sent') = (sent_at is not null))
);
--> statement-breakpoint
create index phishing_campaigns_tenant_idx on public.phishing_campaigns (tenant_id, created_at desc);
--> statement-breakpoint

create table public.phishing_targets (
  id               uuid primary key default gen_random_uuid(),
  partner_id       uuid not null,
  tenant_id        uuid not null,
  campaign_id      uuid not null,
  member_id        uuid not null,
  token_hash       text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  to_address       text not null,
  send_status      text not null default 'pending' check (send_status in ('pending', 'sent', 'failed')),
  provider_id      text,
  send_error       text check (char_length(send_error) <= 300),
  sent_at          timestamptz,
  clicked_at       timestamptz,          -- 初めて訓練用リンクを開いた日時
  click_count      integer not null default 0 check (click_count >= 0),
  report_link_at   timestamptz,          -- 初めて報告用リンクを押した日時
  reported_at      timestamptz,          -- 管理者が「報告済み」にした日時（取り消すと null）
  reported_by      uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, campaign_id) references public.phishing_campaigns (tenant_id, id) on delete cascade,
  foreign key (tenant_id, member_id) references public.members (tenant_id, id),
  unique (campaign_id, member_id),
  unique (tenant_id, id)
);
--> statement-breakpoint
create index phishing_targets_campaign_idx on public.phishing_targets (campaign_id);
--> statement-breakpoint

create table public.phishing_events (
  id             uuid primary key default gen_random_uuid(),
  partner_id     uuid not null,
  tenant_id      uuid not null,
  campaign_id    uuid not null,
  target_id      uuid not null,
  event_type     text not null check (event_type in ('sent', 'send_failed', 'click', 'report_link', 'report_marked', 'report_unmarked')),
  actor_user_id  uuid references auth.users (id) on delete set null,
  occurred_at    timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, target_id) references public.phishing_targets (tenant_id, id)
);
--> statement-breakpoint
create index phishing_events_target_idx on public.phishing_events (target_id, occurred_at);
--> statement-breakpoint
create trigger phishing_events_append_only before update or delete on public.phishing_events
  for each row execute function app.forbid_mutation();
--> statement-breakpoint

-- 送った訓練は消せない（記録を残す）。下書きは消せる
create function app.phishing_campaign_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  f record;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception '送った訓練は削除できません' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    select * into f from app.plan_feature(new.tenant_id, 'phishing_training');
    if not coalesce(f.enabled, false) then
      raise exception 'ご契約のプラン（%）では、標的型メール訓練は使えません', coalesce(f.plan_name, '不明')
        using errcode = '42501', hint = 'plan_feature';
    end if;
  end if;
  new.updated_at := now();
  return new;
end
$$;
--> statement-breakpoint
create trigger phishing_campaigns_guard before insert or update or delete on public.phishing_campaigns
  for each row execute function app.phishing_campaign_guard();
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 権限と RLS：見られるのは自社の管理者だけ。訓練は下書きの間だけ、編集できる管理者が作る・直す・消す
-- ---------------------------------------------------------------------------
alter table public.phishing_campaigns enable row level security;
--> statement-breakpoint
alter table public.phishing_campaigns force row level security;
--> statement-breakpoint
alter table public.phishing_targets enable row level security;
--> statement-breakpoint
alter table public.phishing_targets force row level security;
--> statement-breakpoint
alter table public.phishing_events enable row level security;
--> statement-breakpoint
alter table public.phishing_events force row level security;
--> statement-breakpoint
revoke all on public.phishing_campaigns, public.phishing_targets, public.phishing_events from app_user;
--> statement-breakpoint
grant select, insert, update, delete on public.phishing_campaigns to app_user;
--> statement-breakpoint
grant select on public.phishing_targets, public.phishing_events to app_user;
--> statement-breakpoint
create policy phishing_campaigns_select on public.phishing_campaigns for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy phishing_campaigns_insert on public.phishing_campaigns for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()) and status = 'draft');
--> statement-breakpoint
create policy phishing_campaigns_update on public.phishing_campaigns for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()) and status = 'draft')
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()) and status = 'draft');
--> statement-breakpoint
create policy phishing_campaigns_delete on public.phishing_campaigns for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()) and status = 'draft');
--> statement-breakpoint
create policy phishing_targets_select on public.phishing_targets for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy phishing_events_select on public.phishing_events for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 送る準備：宛先を決めて鍵を登録する（下書きの訓練・自社の有効な受講者でメールあり・1日の上限の中）。
-- メールを送るのは呼び出し側（同じトランザクションで、送った結果を app.phishing_finish_send で残す）
-- ---------------------------------------------------------------------------
create function app.phishing_prepare_send(p_campaign_id uuid, p_member_ids uuid[], p_token_hashes text[], p_limit integer)
returns table (target_id uuid, member_id uuid, member_name text, to_address text, token_hash text)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_tenant uuid := app.active_tenant_id();
  c record;
  f record;
  v_n integer := coalesce(cardinality(p_member_ids), 0);
  v_ok integer;
  v_left integer;
begin
  if v_tenant is null or not app.can_edit_tenant() then
    raise exception '訓練メールを送る権限がありません' using errcode = '42501';
  end if;
  select * into f from app.plan_feature(v_tenant, 'phishing_training');
  if not coalesce(f.enabled, false) then
    raise exception 'ご契約のプラン（%）では、標的型メール訓練は使えません', coalesce(f.plan_name, '不明')
      using errcode = '42501', hint = 'plan_feature';
  end if;
  select pc.id, pc.partner_id, pc.status into c from public.phishing_campaigns pc
   where pc.id = p_campaign_id and pc.tenant_id = v_tenant for update;
  if not found then
    raise exception '訓練が見つかりません' using errcode = '42501';
  end if;
  if c.status <> 'draft' then
    raise exception 'この訓練は送信済みです' using errcode = 'P0001', hint = 'already_sent';
  end if;
  if v_n = 0 or v_n > 500 then
    raise exception '送る相手は1〜500人です' using errcode = '22023';
  end if;
  if coalesce(cardinality(p_token_hashes), 0) <> v_n then
    raise exception '鍵の数が合いません' using errcode = '22023';
  end if;
  if (select count(distinct x) from unnest(p_member_ids) x) <> v_n then
    raise exception '同じ人が重なっています' using errcode = '22023';
  end if;
  -- 自社の有効な受講者で、メールアドレスがある人だけ（1人でも違えば送らない）
  select count(*) into v_ok from public.members m
   where m.id = any(p_member_ids) and m.tenant_id = v_tenant and m.status <> 'inactive'
     and m.email is not null and btrim(m.email) <> '';
  if v_ok <> v_n then
    raise exception '送れない相手が含まれています（自社の有効な受講者で、メールアドレスがある人だけに送れます）'
      using errcode = '42501', hint = 'invalid_target';
  end if;
  perform app.lock_mail_quota();
  v_left := greatest(coalesce(p_limit, 0) - app.mail_sent_today(), 0);
  if v_n > v_left then
    raise exception '今日送れるメールは残り % 通です（今回は % 通）', v_left, v_n using errcode = 'P0001', hint = 'quota';
  end if;

  return query
    with input as (
      select u.mid, u.th from unnest(p_member_ids, p_token_hashes) as u(mid, th)
    ), ins as (
      insert into public.phishing_targets (partner_id, tenant_id, campaign_id, member_id, token_hash, to_address)
      select c.partner_id, v_tenant, c.id, m.id, i.th, btrim(m.email)
        from input i join public.members m on m.id = i.mid and m.tenant_id = v_tenant
      returning id, member_id, to_address, token_hash
    )
    select ins.id, ins.member_id, m.name, ins.to_address, ins.token_hash
      from ins join public.members m on m.id = ins.member_id;
end
$$;
--> statement-breakpoint

-- 送った結果を残し、訓練を「送信済み」にする。p_results：[{ "target_id", "ok", "provider_id", "error" }]
create function app.phishing_finish_send(p_campaign_id uuid, p_results jsonb)
returns table (sent integer, failed integer)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_tenant uuid := app.active_tenant_id();
  v_user uuid := app.current_user_id();
  c record;
  r record;
  v_sent integer := 0;
  v_failed integer := 0;
begin
  if v_tenant is null or not app.can_edit_tenant() then
    raise exception '訓練メールを送る権限がありません' using errcode = '42501';
  end if;
  select pc.id, pc.partner_id, pc.status into c from public.phishing_campaigns pc
   where pc.id = p_campaign_id and pc.tenant_id = v_tenant for update;
  if not found or c.status <> 'draft' then
    raise exception '訓練が見つかりません' using errcode = '42501';
  end if;
  for r in select (x->>'target_id')::uuid as tid, coalesce((x->>'ok')::boolean, false) as ok,
                  left(x->>'provider_id', 100) as pid, left(x->>'error', 300) as err
             from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) x
  loop
    update public.phishing_targets t
       set send_status = case when r.ok then 'sent' else 'failed' end,
           provider_id = case when r.ok then r.pid end,
           send_error = case when r.ok then null else coalesce(r.err, '送信に失敗しました') end,
           sent_at = case when r.ok then now() end
     where t.id = r.tid and t.campaign_id = c.id and t.tenant_id = v_tenant and t.send_status = 'pending';
    if found then
      insert into public.phishing_events (partner_id, tenant_id, campaign_id, target_id, event_type, actor_user_id)
      values (c.partner_id, v_tenant, c.id, r.tid, case when r.ok then 'sent' else 'send_failed' end, v_user);
      if r.ok then v_sent := v_sent + 1; else v_failed := v_failed + 1; end if;
    end if;
  end loop;
  -- 結果が届かなかった宛先は「失敗」にする
  with left_over as (
    update public.phishing_targets t set send_status = 'failed', send_error = '送信の結果が分かりません'
     where t.campaign_id = c.id and t.tenant_id = v_tenant and t.send_status = 'pending'
    returning t.id
  )
  insert into public.phishing_events (partner_id, tenant_id, campaign_id, target_id, event_type, actor_user_id)
  select c.partner_id, v_tenant, c.id, l.id, 'send_failed', v_user from left_over l;
  -- 下書きの更新の決まり（RLS）を通らないよう、この関数の中で状態を変える
  update public.phishing_campaigns pc set status = 'sent', sent_at = now(), sent_by = v_user where pc.id = c.id;
  return query
    select count(*) filter (where t.send_status = 'sent')::integer, count(*) filter (where t.send_status = 'failed')::integer
      from public.phishing_targets t where t.campaign_id = c.id;
end
$$;
--> statement-breakpoint

-- 管理者が「報告済み」を記録する・取り消す
create function app.phishing_set_reported(p_target_id uuid, p_reported boolean)
returns timestamptz
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_tenant uuid := app.active_tenant_id();
  v_user uuid := app.current_user_id();
  t record;
begin
  if v_tenant is null or not app.can_edit_tenant() then
    raise exception '報告の記録を変える権限がありません' using errcode = '42501';
  end if;
  select pt.id, pt.partner_id, pt.campaign_id, pt.reported_at, pt.send_status into t from public.phishing_targets pt
   where pt.id = p_target_id and pt.tenant_id = v_tenant for update;
  if not found then
    raise exception '宛先が見つかりません' using errcode = '42501';
  end if;
  if t.send_status <> 'sent' then
    raise exception '送れなかった宛先です' using errcode = 'P0001';
  end if;
  if coalesce(p_reported, false) and t.reported_at is null then
    update public.phishing_targets pt set reported_at = now(), reported_by = v_user where pt.id = t.id;
    insert into public.phishing_events (partner_id, tenant_id, campaign_id, target_id, event_type, actor_user_id)
    values (t.partner_id, v_tenant, t.campaign_id, t.id, 'report_marked', v_user);
  elsif not coalesce(p_reported, false) and t.reported_at is not null then
    update public.phishing_targets pt set reported_at = null, reported_by = null where pt.id = t.id;
    insert into public.phishing_events (partner_id, tenant_id, campaign_id, target_id, event_type, actor_user_id)
    values (t.partner_id, v_tenant, t.campaign_id, t.id, 'report_unmarked', v_user);
  end if;
  return (select pt.reported_at from public.phishing_targets pt where pt.id = t.id);
end
$$;
--> statement-breakpoint

-- 訓練用リンク・報告用リンクの先（ログインなし）：鍵のハッシュで宛先を探し、開いた・押したを記録して、
-- 種明かしのページに出す中身だけを返す（受講者の名前・アドレスは返さない）。
-- p_kind：'click'（訓練用リンクを開いた）/ 'report_link'（報告用リンクを押した）/ 'view'（記録せずに中身だけ）
-- 同じ宛先・同じ種類が10秒以内に続いたら、記録は1回にまとめる
create function app.phishing_open(p_token_hash text, p_kind text)
returns table (tenant_name text, theme text, difficulty text, sender_kind text, sender_name text, subject text,
               hints jsonb, report_guide text, clicked boolean, reported boolean)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  t record;
begin
  if p_kind is null or p_kind not in ('click', 'report_link', 'view') then
    raise exception '記録の種類が正しくありません' using errcode = '22023';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return;
  end if;
  select pt.id, pt.partner_id, pt.tenant_id, pt.campaign_id, pt.send_status into t
    from public.phishing_targets pt join public.phishing_campaigns pc on pc.id = pt.campaign_id
   where pt.token_hash = p_token_hash and pc.status = 'sent'
     for update of pt;
  if not found then
    return;
  end if;
  if p_kind <> 'view' and t.send_status = 'sent'
     and not exists (select 1 from public.phishing_events e
                      where e.target_id = t.id and e.event_type = p_kind and e.occurred_at > now() - interval '10 seconds') then
    if p_kind = 'click' then
      update public.phishing_targets pt
         set clicked_at = coalesce(pt.clicked_at, now()), click_count = pt.click_count + 1 where pt.id = t.id;
    else
      update public.phishing_targets pt set report_link_at = coalesce(pt.report_link_at, now()) where pt.id = t.id;
    end if;
    insert into public.phishing_events (partner_id, tenant_id, campaign_id, target_id, event_type)
    values (t.partner_id, t.tenant_id, t.campaign_id, t.id, p_kind);
  end if;
  return query
    select tn.display_name, pc.theme, pc.difficulty, pc.sender_kind, pc.sender_name, pc.subject, pc.hints, pc.report_guide,
           pt.clicked_at is not null, (pt.report_link_at is not null or pt.reported_at is not null)
      from public.phishing_targets pt
      join public.phishing_campaigns pc on pc.id = pt.campaign_id
      join public.tenants tn on tn.id = pt.tenant_id
     where pt.id = t.id;
end
$$;
--> statement-breakpoint

-- 訓練メールの文面の AI 生成を始めてよいか（プラン・会社の月の回数・同じ人の短時間の回数）。回数は ai_api_calls で数える
create function app.phishing_ai_check(p_monthly_limit integer, p_burst_limit integer, p_burst_minutes integer)
returns integer
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := app.active_tenant_id();
  v_user uuid := app.current_user_id();
  f record;
  v_used integer;
begin
  if v_tenant is null or not app.can_edit_tenant() then
    raise exception '訓練メールを作る権限がありません' using errcode = '42501';
  end if;
  select * into f from app.plan_feature(v_tenant, 'phishing_training');
  if not coalesce(f.enabled, false) then
    raise exception 'ご契約のプラン（%）では、標的型メール訓練は使えません', coalesce(f.plan_name, '不明')
      using errcode = '42501', hint = 'plan_feature';
  end if;
  select count(*)::integer into v_used from public.ai_api_calls c
   where c.tenant_id = v_tenant and c.feature = 'phishing_mail' and c.attempt = 1
     and c.created_at >= date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo';
  if p_monthly_limit is not null and v_used >= p_monthly_limit then
    raise exception '今月の訓練メールの生成の上限（% 回）に達しました', p_monthly_limit using errcode = 'P0001', hint = 'monthly_limit';
  end if;
  if (select count(*) from public.ai_api_calls c
       where c.user_id = v_user and c.feature = 'phishing_mail' and c.attempt = 1
         and c.created_at > now() - make_interval(mins => p_burst_minutes)) >= p_burst_limit then
    raise exception '短い時間に続けて生成しています。% 分ほど待ってからやり直してください', p_burst_minutes
      using errcode = 'P0001', hint = 'rate_limit';
  end if;
  return v_used;
end
$$;
--> statement-breakpoint

-- OEM：会社ごとの集計だけ（受講者個人は出さない）。送った人数が5人未満の会社は、数を出さない
create function app.phishing_by_tenant()
returns table (tenant_id uuid, tenant_name text, campaigns integer, sent integer, clicked integer, reported integer)
language sql stable security definer set search_path = ''
as $$
  with agg as (
    select pt.tenant_id,
           count(distinct pt.campaign_id)::integer as campaigns,
           count(*) filter (where pt.send_status = 'sent')::integer as sent,
           count(*) filter (where pt.send_status = 'sent' and pt.clicked_at is not null)::integer as clicked,
           count(*) filter (where pt.send_status = 'sent' and (pt.reported_at is not null or pt.report_link_at is not null))::integer as reported
      from public.phishing_targets pt
     where pt.partner_id = app.active_partner_id()
     group by pt.tenant_id
  )
  select t.id, t.display_name, coalesce(a.campaigns, 0),
         case when coalesce(a.sent, 0) >= 5 then a.sent end,
         case when coalesce(a.sent, 0) >= 5 then a.clicked end,
         case when coalesce(a.sent, 0) >= 5 then a.reported end
    from public.tenants t left join agg a on a.tenant_id = t.id
   where t.partner_id = app.active_partner_id() and t.status <> 'deleted'
   order by t.display_name
$$;
--> statement-breakpoint

revoke execute on function app.phishing_campaign_guard() from public;
--> statement-breakpoint
revoke execute on function app.phishing_prepare_send(uuid, uuid[], text[], integer), app.phishing_finish_send(uuid, jsonb),
  app.phishing_set_reported(uuid, boolean), app.phishing_open(text, text), app.phishing_ai_check(integer, integer, integer),
  app.phishing_by_tenant() from public;
--> statement-breakpoint
grant execute on function app.phishing_prepare_send(uuid, uuid[], text[], integer), app.phishing_finish_send(uuid, jsonb),
  app.phishing_set_reported(uuid, boolean), app.phishing_open(text, text), app.phishing_ai_check(integer, integer, integer),
  app.phishing_by_tenant() to app_user;
