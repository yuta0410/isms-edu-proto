-- =============================================================================
-- 0021 標準教材の承認を、各社の管理者が会社ごとに行う
--
-- 1. 運営（OEM のパートナーの管理者）：教材スタジオの下書きを「各社に提供」する（＝これまでの承認。版は承認済みで中身は変えられない）。
--    提供の取り消し（courses.withdrawn_at）：各社で未承認の会社の一覧からは下がる。すでに承認した会社には残る
-- 2. 各社の管理者：運営提供の教材の今の版を「承認」する（会社ごと・版ごと）。承認した会社だけが配信できる（配信のトリガー）
--    承認の記録（tenant_course_approvals）は追記のみ。承認者・日時を残し、証跡・記録の画面と証跡 PDF に出す
--    承認は DB の関数 app.approve_provided_course だけで行う（app_user は直接書けない。他社の承認は作れない・変えられない）
-- 3. 今あるデータ：承認済みの標準教材は「提供済み」のまま。配信したことのある会社は、配信した版と今の版を
--    「承認済み」として記録する（承認者は「移行」。配信や受講の記録は変えない）。下書きは下書きのまま
-- 監修の印（監修前・監修済み）はこれまでどおり運営が付ける
-- =============================================================================
alter table public.courses add column withdrawn_at timestamptz;
--> statement-breakpoint

create table public.tenant_course_approvals (
  id                 uuid primary key default gen_random_uuid(),
  partner_id         uuid not null,
  tenant_id          uuid not null,
  course_id          uuid not null references public.courses (id),
  course_version_id  uuid not null references public.course_versions (id),
  approved_by        uuid references auth.users (id) on delete set null,
  approved_by_label  text not null,          -- 承認者の氏名（ユーザーを消しても残す）
  approved_at        timestamptz not null default now(),
  note               text,                   -- 例：移行のときの説明
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  unique (tenant_id, course_version_id)
);
--> statement-breakpoint
create index tenant_course_approvals_course_idx on public.tenant_course_approvals (course_id, tenant_id);
--> statement-breakpoint
create trigger tenant_course_approvals_append_only before update or delete on public.tenant_course_approvals
  for each row execute function app.forbid_mutation();
--> statement-breakpoint
alter table public.tenant_course_approvals enable row level security;
--> statement-breakpoint
alter table public.tenant_course_approvals force row level security;
--> statement-breakpoint
revoke all on public.tenant_course_approvals from app_user;
--> statement-breakpoint
grant select on public.tenant_course_approvals to app_user;
--> statement-breakpoint
-- 見えるのは自社の承認（会社の管理者）と、担当の会社の承認（OEM）
create policy tenant_course_approvals_select on public.tenant_course_approvals for select to app_user
  using (tenant_id = (select app.active_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint

-- 自社（受講者は受講している会社）がこの教材のどれかの版を承認しているか
create function app.tenant_approved_course(p_course_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.tenant_course_approvals a
                  where a.course_id = p_course_id
                    and a.tenant_id = coalesce(app.active_tenant_id(), app.learner_tenant_id()))
$$;
--> statement-breakpoint
revoke execute on function app.tenant_approved_course(uuid) from public;
--> statement-breakpoint
grant execute on function app.tenant_approved_course(uuid) to app_user;
--> statement-breakpoint

-- 会社の管理者が、運営提供の教材の今の版を承認する（同じ版をもう一度承認しても記録は増えない）
create function app.approve_provided_course(p_version_id uuid)
returns table (approval_id uuid, approved_at timestamptz, created boolean)
language plpgsql volatile security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_tenant uuid := app.active_tenant_id();
  v_partner uuid;
  v_course uuid;
  v_label text;
begin
  if v_tenant is null or not app.can_edit_tenant() then
    raise exception 'approve_not_allowed' using errcode = '42501';
  end if;
  select c.id into v_course
    from public.course_versions v join public.courses c on c.id = v.course_id
   where v.id = p_version_id and v.status = 'approved' and c.scope = 'standard'
     and c.current_version_id = v.id and c.archived_at is null and c.withdrawn_at is null;
  if v_course is null then
    raise exception 'approve_not_provided' using errcode = '22023';
  end if;
  select t.partner_id into v_partner from public.tenants t where t.id = v_tenant;
  select coalesce(nullif(trim(u.name), ''), u.email) into v_label from auth.users u where u.id = app.current_user_id();
  return query
    insert into public.tenant_course_approvals (partner_id, tenant_id, course_id, course_version_id, approved_by, approved_by_label)
    values (v_partner, v_tenant, v_course, p_version_id, app.current_user_id(), coalesce(v_label, '—'))
    on conflict (tenant_id, course_version_id) do nothing
    returning id, approved_at, true;
  if not found then
    return query select a.id, a.approved_at, false from public.tenant_course_approvals a
                  where a.tenant_id = v_tenant and a.course_version_id = p_version_id;
  end if;
end
$$;
--> statement-breakpoint
revoke execute on function app.approve_provided_course(uuid) from public;
--> statement-breakpoint
grant execute on function app.approve_provided_course(uuid) to app_user;
--> statement-breakpoint

-- 一覧：提供を取り消した標準教材は、承認したことのある会社（とその受講者）と運営にだけ見える
drop policy courses_select on public.courses;
--> statement-breakpoint
create policy courses_select on public.courses for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null
          and ((select app.can_manage_standard())
               or (current_version_id is not null and (withdrawn_at is null or app.tenant_approved_course(id)))))
      or (tenant_id is null and partner_id = (select app.context_partner_id()) and current_version_id is not null)
      or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id())
      or partner_id = (select app.active_partner_id()));
--> statement-breakpoint

-- 配信：標準教材は、その会社が承認した版だけ（これまでの「承認済みの版・使える教材」の確認に足す）
create or replace function app.check_delivery_course_version() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v record;
begin
  select cv.status, c.scope, c.partner_id, c.tenant_id into v
    from public.course_versions cv join public.courses c on c.id = cv.course_id
   where cv.id = new.course_version_id;
  if v.status is distinct from 'approved' then
    raise exception 'course version % is not approved', new.course_version_id
      using errcode = 'check_violation';
  end if;
  if not (v.scope = 'standard'
          or (v.scope = 'partner' and v.partner_id = new.partner_id)
          or (v.scope = 'tenant' and v.tenant_id = new.tenant_id)) then
    raise exception 'course version % is not available to tenant %', new.course_version_id, new.tenant_id
      using errcode = 'check_violation';
  end if;
  if v.scope = 'standard' and not app.tenant_course_version_approved(new.tenant_id, new.course_version_id) then
    raise exception 'course version % is not approved by tenant %', new.course_version_id, new.tenant_id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
--> statement-breakpoint
create function app.tenant_course_version_approved(p_tenant_id uuid, p_version_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.tenant_course_approvals a where a.tenant_id = p_tenant_id and a.course_version_id = p_version_id)
$$;
--> statement-breakpoint
revoke execute on function app.tenant_course_version_approved(uuid, uuid) from public;
--> statement-breakpoint
grant execute on function app.tenant_course_version_approved(uuid, uuid) to app_user;
--> statement-breakpoint

-- 今あるデータ：配信したことのある会社は、配信した版と今の版を承認済みとして記録する（中止した配信は除く）
insert into public.tenant_course_approvals (partner_id, tenant_id, course_id, course_version_id, approved_by, approved_by_label, approved_at, note)
select x.partner_id, x.tenant_id, x.course_id, x.version_id, null, '（移行）', x.first_at, '標準教材の承認を各社で行う仕組みに移ったとき、配信していたため承認済みとして記録'
  from (
    select d.partner_id, d.tenant_id, c.id as course_id, d.course_version_id as version_id, min(d.distributed_at) as first_at
      from public.deliveries d
      join public.course_versions v on v.id = d.course_version_id
      join public.courses c on c.id = v.course_id
     where c.scope = 'standard' and d.status <> 'cancelled'
     group by d.partner_id, d.tenant_id, c.id, d.course_version_id
    union
    select d.partner_id, d.tenant_id, c.id, c.current_version_id, min(d.distributed_at)
      from public.deliveries d
      join public.course_versions v on v.id = d.course_version_id
      join public.courses c on c.id = v.course_id
     where c.scope = 'standard' and d.status <> 'cancelled' and c.current_version_id is not null
     group by d.partner_id, d.tenant_id, c.id, c.current_version_id
  ) x
on conflict (tenant_id, course_version_id) do nothing;
