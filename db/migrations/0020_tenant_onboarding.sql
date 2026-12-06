-- =============================================================================
-- 0020 新規テナント開設を OEM の画面から行う（これまでは ops:tenant:create・ops:invite）
--
-- 1. 会社の開設・管理者の招待・状態の切り替えができるのは、運営＝パートナーの管理者（partner_owner）だけ
--    （app.is_partner_owner）。これまで会社の作成・変更は、パートナーの担当者（partner_consultant）にも RLS で許していた
-- 2. 管理者の招待（ユーザー・所属・初回パスワード設定のリンク）は DB の関数 app.invite_tenant_admin で行う
--    （app_user は auth スキーマに書けないため。ops:invite と同じ形のリンク＝auth.verifications の reset-password:<token>）
-- 3. 停止中（suspended など、trial・active 以外）の会社は、管理者も受講者も使えない
--    - 管理者：app.active_tenant_id()・app.tenant_role() が停止中の会社を返さない（RLS で何も見えない・書けない）。
--      ログインそのものも app.login_blocked() で断る（lib/auth.ts）
--    - 受講者：これまでどおり（0002 のリンクとセッションの確認が trial・active だけ）
-- 4. 会社のメモ（tenants.note）
-- 削除は画面では行わない（ops:tenant:purge のまま）
-- =============================================================================
alter table public.tenants add column note text check (char_length(note) <= 1000);
--> statement-breakpoint

-- 停止中の会社の管理者には文脈を与えない
create or replace function app.active_tenant_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.tenant_id from public.memberships m
    join public.tenants t on t.id = m.tenant_id and t.status in ('trial', 'active')
   where m.user_id = app.current_user_id()
     and m.tenant_id = app.current_tenant_id()
     and m.scope_type = 'tenant' and m.status = 'active'
$$;
--> statement-breakpoint
create or replace function app.tenant_role() returns text
language sql stable security definer set search_path = ''
as $$
  select m.role from public.memberships m
    join public.tenants t on t.id = m.tenant_id and t.status in ('trial', 'active')
   where m.user_id = app.current_user_id()
     and m.tenant_id = app.current_tenant_id()
     and m.scope_type = 'tenant' and m.status = 'active'
$$;
--> statement-breakpoint

-- 運営（パートナーの管理者）として操作している
create function app.is_partner_owner() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.active_partner_id() is not null and app.partner_role() = 'partner_owner', false)
$$;
--> statement-breakpoint
revoke execute on function app.is_partner_owner() from public;
--> statement-breakpoint
grant execute on function app.is_partner_owner() to app_user;
--> statement-breakpoint

-- 会社の作成・変更：パートナー側は管理者（partner_owner）だけ。会社の管理者が自社の設定を変える分はそのまま
drop policy tenants_partner_insert on public.tenants;
--> statement-breakpoint
create policy tenants_partner_insert on public.tenants for insert to app_user
  with check (partner_id = (select app.active_partner_id()) and (select app.is_partner_owner()));
--> statement-breakpoint
drop policy tenants_update on public.tenants;
--> statement-breakpoint
create policy tenants_update on public.tenants for update to app_user
  using ((id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
      or (partner_id = (select app.active_partner_id()) and (select app.is_partner_owner())))
  with check ((id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
      or (partner_id = (select app.active_partner_id()) and (select app.is_partner_owner())));
--> statement-breakpoint

-- 会社の管理者を招待する（ユーザーがなければ作り、所属を登録し、初回パスワード設定のリンクを作る）。
-- 送り直しも同じ関数（前のリンクは使えなくする）。メールはアプリが送る（トークンはアプリが作って渡す）
create function app.invite_tenant_admin(p_tenant_id uuid, p_email text, p_name text, p_role text, p_token text, p_hours integer)
returns table (user_id uuid, created boolean)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_partner uuid;
  v_user uuid;
  v_created boolean := false;
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := trim(coalesce(p_name, ''));
begin
  if not app.is_partner_owner() then
    raise exception 'invite_not_allowed' using errcode = '42501';
  end if;
  select t.partner_id into v_partner from public.tenants t
   where t.id = p_tenant_id and t.partner_id = app.active_partner_id() and t.status <> 'deleted';
  if v_partner is null then
    raise exception 'invite_not_allowed' using errcode = '42501';
  end if;
  if p_role not in ('tenant_owner', 'tenant_admin') then
    raise exception 'invite_bad_role' using errcode = '22023';
  end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(v_email) > 254 then
    raise exception 'invite_bad_email' using errcode = '22023';
  end if;
  if char_length(v_name) not between 1 and 100 then
    raise exception 'invite_bad_name' using errcode = '22023';
  end if;
  if p_token is null or char_length(p_token) < 24 or p_hours not between 1 and 168 then
    raise exception 'invite_bad_token' using errcode = '22023';
  end if;

  select u.id into v_user from auth.users u where lower(u.email) = v_email;
  if v_user is null then
    insert into auth.users (name, email, email_verified) values (v_name, v_email, true) returning id into v_user;
    v_created := true;
  elsif exists (select 1 from public.memberships m where m.user_id = v_user and m.tenant_id is distinct from p_tenant_id) then
    -- 運営・別の会社で使っているアドレス（所属が増えると、ログインしたときに使う会社が変わるため断る）
    raise exception 'invite_email_in_use' using errcode = '23505';
  end if;

  insert into public.memberships (user_id, scope_type, partner_id, tenant_id, role, status, invited_by, invited_at)
  values (v_user, 'tenant', v_partner, p_tenant_id, p_role, 'active', app.current_user_id(), now())
  on conflict (user_id, partner_id, tenant_id)
  do update set role = excluded.role, status = 'active', invited_by = excluded.invited_by, invited_at = now(), updated_at = now();

  delete from auth.verifications v where v.value = v_user::text and v.identifier like 'reset-password:%';
  insert into auth.verifications (identifier, value, expires_at)
  values ('reset-password:' || p_token, v_user::text, now() + make_interval(hours => p_hours));
  return query select v_user, v_created;
end
$$;
--> statement-breakpoint
revoke execute on function app.invite_tenant_admin(uuid, text, text, text, text, integer) from public;
--> statement-breakpoint
grant execute on function app.invite_tenant_admin(uuid, text, text, text, text, integer) to app_user;
--> statement-breakpoint

-- 運営向け：担当の会社の管理者と招待の状況（パスワードを設定済みか）。運営（partner_owner）だけに返す
create function app.partner_tenant_admins()
returns table (tenant_id uuid, user_id uuid, name text, email text, role text, has_password boolean, invited_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select m.tenant_id, u.id, u.name, u.email, m.role,
         exists (select 1 from auth.accounts a where a.user_id = u.id and a.provider_id = 'credential' and a.password is not null),
         m.invited_at
    from public.memberships m
    join auth.users u on u.id = m.user_id
    join public.tenants t on t.id = m.tenant_id
   where app.is_partner_owner()
     and t.partner_id = app.active_partner_id()
     and m.scope_type = 'tenant' and m.status = 'active' and m.role in ('tenant_owner', 'tenant_admin')
   order by m.tenant_id, m.role = 'tenant_owner' desc, m.created_at
$$;
--> statement-breakpoint
revoke execute on function app.partner_tenant_admins() from public;
--> statement-breakpoint
grant execute on function app.partner_tenant_admins() to app_user;
--> statement-breakpoint

-- ログインを断るか：会社の所属しかなく、その会社がすべて停止中（trial・active 以外）のとき
create function app.login_blocked() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.memberships m
                  where m.user_id = app.current_user_id() and m.status = 'active' and m.scope_type = 'tenant')
     and not exists (select 1 from public.memberships m
                      left join public.tenants t on t.id = m.tenant_id
                     where m.user_id = app.current_user_id() and m.status = 'active'
                       and (m.scope_type <> 'tenant' or t.status in ('trial', 'active')))
$$;
--> statement-breakpoint
revoke execute on function app.login_blocked() from public;
--> statement-breakpoint
grant execute on function app.login_blocked() to app_user;
