-- =============================================================================
-- T06：受講者の個別ログインリンクとログイン状態
--
-- - リンクの鍵・Cookie の値はアプリが作り、DB には SHA-256 のハッシュ値だけを保存する
--   （DB の中身が漏れてもリンクやログイン状態は作れない）
-- - 2つの表はアプリ（app_user）から直接読み書きできない（RLS を有効にしてポリシーなし、
--   権限も外す）。決まった処理だけを SECURITY DEFINER の関数で行う：
--     app.issue_learner_link()            … 会社の管理者が自社の受講者に発行
--     app.issue_learner_links_by_email()  … 受講者が自分のメールアドレスで再発行を依頼
--     app.peek_learner_link()             … リンクを開いたときの状態確認（使用済みにしない）
--     app.redeem_learner_link()           … 「受講を始める」を押したとき（POST）に使用済みにし、
--                                            ログイン状態を作る
--     app.resolve_learner_session()       … 受講画面を開くたびの確認（30日、使うたびに延長）
--     app.revoke_learner_session()        … ログアウト
-- - リンクの有効期限：配信に紐づくリンクは受講期限の日の終わり（日本時間）まで。
--   期限を過ぎた配信・配信に紐づかないリンクは発行から14日
-- =============================================================================
create table public.learner_link_tokens (
  id           uuid primary key default gen_random_uuid(),
  partner_id   uuid not null,
  tenant_id    uuid not null,
  member_id    uuid not null,
  delivery_id  uuid,
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at   timestamptz not null,
  used_at      timestamptz,
  created_by   uuid references auth.users (id) on delete set null, -- null は受講者本人の再発行依頼
  created_at   timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, member_id) references public.members (tenant_id, id) on delete cascade,
  foreign key (tenant_id, delivery_id) references public.deliveries (tenant_id, id) on delete cascade
);
--> statement-breakpoint
create index learner_link_tokens_member_idx on public.learner_link_tokens (member_id, created_at desc);
--> statement-breakpoint
create table public.learner_sessions (
  id            uuid primary key default gen_random_uuid(),
  partner_id    uuid not null,
  tenant_id     uuid not null,
  member_id     uuid not null,
  token_hash    text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at    timestamptz not null,
  last_seen_at  timestamptz not null default now(),
  revoked_at    timestamptz,
  created_at    timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, member_id) references public.members (tenant_id, id) on delete cascade
);
--> statement-breakpoint
create index learner_sessions_member_idx on public.learner_sessions (member_id);
--> statement-breakpoint
alter table public.learner_link_tokens enable row level security;
--> statement-breakpoint
alter table public.learner_link_tokens force row level security;
--> statement-breakpoint
alter table public.learner_sessions enable row level security;
--> statement-breakpoint
alter table public.learner_sessions force row level security;
--> statement-breakpoint
revoke all on public.learner_link_tokens, public.learner_sessions from app_user;
--> statement-breakpoint

-- リンクの有効期限（配信の受講期限の日の終わり。過ぎていれば・配信なしなら14日）
create function app.learner_link_expiry(p_delivery_id uuid) returns timestamptz
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select ((d.due_on + 1)::timestamp at time zone 'Asia/Tokyo') from public.deliveries d
      where d.id = p_delivery_id and ((d.due_on + 1)::timestamp at time zone 'Asia/Tokyo') > now()),
    now() + interval '14 days')
$$;
--> statement-breakpoint

-- 会社の管理者が自社の受講者にリンクを発行する。戻り値は有効期限
create function app.issue_learner_link(p_member_id uuid, p_delivery_id uuid, p_token_hash text)
returns timestamptz
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_member public.members;
  v_expires timestamptz;
begin
  if not app.can_edit_tenant() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into v_member from public.members m
   where m.id = p_member_id and m.tenant_id = app.active_tenant_id() and m.status <> 'inactive';
  if not found then
    raise exception 'member not found' using errcode = '42501';
  end if;
  if p_delivery_id is not null and not exists (
       select 1 from public.enrollments e
        where e.delivery_id = p_delivery_id and e.member_id = p_member_id) then
    raise exception 'not enrolled' using errcode = '42501';
  end if;
  v_expires := app.learner_link_expiry(p_delivery_id);
  insert into public.learner_link_tokens (partner_id, tenant_id, member_id, delivery_id, token_hash, expires_at, created_by)
  values (v_member.partner_id, v_member.tenant_id, v_member.id, p_delivery_id, p_token_hash, v_expires, app.current_user_id());
  return v_expires;
end
$$;
--> statement-breakpoint

-- 受講者本人による再発行の依頼（ログイン前）。メールアドレスが一致する有効な受講者ごとに
-- 1件発行する（複数の会社に登録されている人もいる）。2分以内に依頼済みの人は飛ばす。
-- p_token_hashes は発行する候補の数だけ渡す（足りない分は発行しない）
create function app.issue_learner_links_by_email(p_email text, p_token_hashes text[])
returns table (token_hash text, member_name text, tenant_name text, expires_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r record;
  i integer := 0;
begin
  for r in
    select m.id, m.partner_id, m.tenant_id, m.name, t.display_name
      from public.members m join public.tenants t on t.id = m.tenant_id
     where lower(m.email) = lower(trim(p_email)) and m.status <> 'inactive' and t.status in ('trial', 'active')
     order by m.created_at
  loop
    exit when i >= coalesce(cardinality(p_token_hashes), 0);
    continue when exists (
      select 1 from public.learner_link_tokens l
       where l.member_id = r.id and l.created_by is null and l.created_at > now() - interval '2 minutes');
    i := i + 1;
    token_hash := p_token_hashes[i];
    member_name := r.name;
    tenant_name := r.display_name;
    expires_at := now() + interval '14 days';
    insert into public.learner_link_tokens (partner_id, tenant_id, member_id, token_hash, expires_at)
    values (r.partner_id, r.tenant_id, r.id, token_hash, expires_at);
    return next;
  end loop;
end
$$;
--> statement-breakpoint

-- リンクを開いたときの状態（valid / used / expired / invalid）。使用済みにはしない
create function app.peek_learner_link(p_token_hash text)
returns table (state text, member_name text, tenant_name text, course_title text)
language sql stable security definer set search_path = ''
as $$
  select case
           when m.status = 'inactive' or t.status not in ('trial', 'active') then 'invalid'
           when l.used_at is not null then 'used'
           when l.expires_at <= now() then 'expired'
           else 'valid' end,
         case when l.used_at is null and l.expires_at > now() then m.name end,
         t.display_name,
         d.title
    from public.learner_link_tokens l
    join public.members m on m.id = l.member_id
    join public.tenants t on t.id = l.tenant_id
    left join public.deliveries d on d.id = l.delivery_id
   where l.token_hash = p_token_hash
$$;
--> statement-breakpoint

-- 「受講を始める」（POST）：リンクを使用済みにして、30日のログイン状態を作る。
-- 使えないリンクなら0行
create function app.redeem_learner_link(p_token_hash text, p_session_hash text)
returns table (member_id uuid, tenant_id uuid, delivery_id uuid, session_expires_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_link public.learner_link_tokens;
begin
  select l.* into v_link from public.learner_link_tokens l
    join public.members m on m.id = l.member_id
    join public.tenants t on t.id = l.tenant_id
   where l.token_hash = p_token_hash and l.used_at is null and l.expires_at > now()
     and m.status <> 'inactive' and t.status in ('trial', 'active')
   for update of l;
  if not found then
    return;
  end if;
  update public.learner_link_tokens set used_at = now() where id = v_link.id;
  update public.members m
     set last_access_at = now(),
         status = case when m.status = 'invited' then 'active' else m.status end
   where m.id = v_link.member_id;
  member_id := v_link.member_id;
  tenant_id := v_link.tenant_id;
  delivery_id := v_link.delivery_id;
  session_expires_at := now() + interval '30 days';
  insert into public.learner_sessions (partner_id, tenant_id, member_id, token_hash, expires_at)
  values (v_link.partner_id, v_link.tenant_id, v_link.member_id, p_session_hash, session_expires_at);
  return next;
end
$$;
--> statement-breakpoint

-- 受講画面を開くたびの確認。有効なら期限を30日後に延ばす（書き込みは1時間に1回まで）
create function app.resolve_learner_session(p_session_hash text)
returns table (member_id uuid, tenant_id uuid, partner_id uuid, session_expires_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_s public.learner_sessions;
begin
  select s.* into v_s from public.learner_sessions s
    join public.members m on m.id = s.member_id
    join public.tenants t on t.id = s.tenant_id
   where s.token_hash = p_session_hash and s.revoked_at is null and s.expires_at > now()
     and m.status <> 'inactive' and t.status in ('trial', 'active');
  if not found then
    return;
  end if;
  if v_s.last_seen_at < now() - interval '1 hour' then
    update public.learner_sessions
       set last_seen_at = now(), expires_at = now() + interval '30 days'
     where id = v_s.id
     returning expires_at into v_s.expires_at;
    update public.members set last_access_at = now() where id = v_s.member_id;
  end if;
  member_id := v_s.member_id;
  tenant_id := v_s.tenant_id;
  partner_id := v_s.partner_id;
  session_expires_at := v_s.expires_at;
  return next;
end
$$;
--> statement-breakpoint

create function app.revoke_learner_session(p_session_hash text) returns void
language sql volatile security definer set search_path = ''
as $$
  update public.learner_sessions set revoked_at = now()
   where token_hash = p_session_hash and revoked_at is null
$$;
--> statement-breakpoint
revoke execute on function app.learner_link_expiry(uuid), app.issue_learner_link(uuid, uuid, text),
  app.issue_learner_links_by_email(text, text[]), app.peek_learner_link(text),
  app.redeem_learner_link(text, text), app.resolve_learner_session(text),
  app.revoke_learner_session(text) from public;
--> statement-breakpoint
grant execute on function app.issue_learner_link(uuid, uuid, text),
  app.issue_learner_links_by_email(text, text[]), app.peek_learner_link(text),
  app.redeem_learner_link(text, text), app.resolve_learner_session(text),
  app.revoke_learner_session(text) to app_user;
