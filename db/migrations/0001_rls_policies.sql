-- =============================================================================
-- T02：RLS ポリシー（行レベルの権限制御）
--
-- アプリ（app_user）はトランザクションごとに set_config で文脈を渡す：
--   app.user_id（管理者）/ app.partner_id / app.tenant_id / app.member_id（受講者）
-- その値をそのまま信じず、memberships（管理者の所属）・members（受講者）と照合した
-- 「有効な文脈」だけで行を絞る：
--   app.active_tenant_id()  … テナントの管理者として所属しているテナント
--   app.active_partner_id() … パートナー（OEM）の担当者として所属しているパートナー
--   app.active_member_id()  … 受講者本人（T06 のマジックリンク検証後にサーバーが設定）
--
-- 方針
--   - テナント管理者：自社の行だけ。tenant_viewer は読むだけ
--   - OEM（パートナー）：担当テナントの企業・配信・教材は見えるが、受講者個人の行
--     （members / enrollments / learning_events / evidence_reports）は見えない。
--     受講状況は集計関数 app.partner_delivery_summary() だけで返す
--   - 受講者：自分の行・自分の受講記録・配信された教材だけ。学習ログは自分の分を追記のみ
--   - 所有者ロール（マイグレーション・シード）は BYPASSRLS のため対象外
-- =============================================================================
create function app.active_tenant_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.tenant_id from public.memberships m
   where m.user_id = app.current_user_id()
     and m.tenant_id = app.current_tenant_id()
     and m.scope_type = 'tenant' and m.status = 'active'
$$;
--> statement-breakpoint
create function app.tenant_role() returns text
language sql stable security definer set search_path = ''
as $$
  select m.role from public.memberships m
   where m.user_id = app.current_user_id()
     and m.tenant_id = app.current_tenant_id()
     and m.scope_type = 'tenant' and m.status = 'active'
$$;
--> statement-breakpoint
-- テナントのデータを書き換えられる（tenant_owner / tenant_admin）
create function app.can_edit_tenant() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.tenant_role() in ('tenant_owner', 'tenant_admin'), false)
$$;
--> statement-breakpoint
create function app.active_partner_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.partner_id from public.memberships m
   where m.user_id = app.current_user_id()
     and m.partner_id = app.current_partner_id()
     and m.scope_type = 'partner' and m.status = 'active'
$$;
--> statement-breakpoint
create function app.partner_role() returns text
language sql stable security definer set search_path = ''
as $$
  select m.role from public.memberships m
   where m.user_id = app.current_user_id()
     and m.partner_id = app.current_partner_id()
     and m.scope_type = 'partner' and m.status = 'active'
$$;
--> statement-breakpoint
-- 受講者本人。tenant_id も一致し、無効化されていない受講者だけ
create function app.active_member_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.id from public.members m
   where m.id = app.current_member_id()
     and m.tenant_id = app.current_tenant_id()
     and m.status <> 'inactive'
$$;
--> statement-breakpoint
create function app.learner_tenant_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.tenant_id from public.members m where m.id = app.active_member_id()
$$;
--> statement-breakpoint
-- 文脈が属するパートナー（OEM 担当者・テナント管理者・受講者のいずれか）
create function app.context_partner_id() returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    app.active_partner_id(),
    (select t.partner_id from public.tenants t
      where t.id = coalesce(app.active_tenant_id(), app.learner_tenant_id())))
$$;
--> statement-breakpoint
-- OEM 向けの集計（配信ごとの対象人数・完了人数・平均点）。個人の行は返さない
create function app.partner_delivery_summary()
returns table (tenant_id uuid, delivery_id uuid, title text, due_on date,
               target_count integer, completed_count integer, avg_score integer)
language sql stable security definer set search_path = ''
as $$
  select d.tenant_id, d.id, d.title, d.due_on,
         count(e.id)::int,
         (count(e.id) filter (where e.status = 'completed'))::int,
         round(avg(e.score_rate) filter (where e.status = 'completed'))::int
    from public.deliveries d
    left join public.enrollments e on e.delivery_id = d.id
   where d.partner_id = app.active_partner_id()
   group by d.tenant_id, d.id, d.title, d.due_on
$$;
--> statement-breakpoint
revoke execute on function app.active_tenant_id(), app.tenant_role(), app.can_edit_tenant(),
  app.active_partner_id(), app.partner_role(), app.active_member_id(), app.learner_tenant_id(),
  app.context_partner_id(), app.partner_delivery_summary() from public;
--> statement-breakpoint
grant execute on function app.active_tenant_id(), app.tenant_role(), app.can_edit_tenant(),
  app.active_partner_id(), app.partner_role(), app.active_member_id(), app.learner_tenant_id(),
  app.context_partner_id(), app.partner_delivery_summary() to app_user;
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- partners / tenants
-- ---------------------------------------------------------------------------
create policy partners_select on public.partners for select to app_user
  using (id = (select app.context_partner_id()));
--> statement-breakpoint
create policy tenants_select on public.tenants for select to app_user
  using (id = (select app.active_tenant_id()) or id = (select app.learner_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy tenants_partner_insert on public.tenants for insert to app_user
  with check (partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy tenants_update on public.tenants for update to app_user
  using ((id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()))
  with check ((id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- memberships：自分の所属、自社の管理者一覧、担当パートナーの所属
-- ---------------------------------------------------------------------------
create policy memberships_select on public.memberships for select to app_user
  using (user_id = (select app.current_user_id()) or tenant_id = (select app.active_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy memberships_insert on public.memberships for insert to app_user
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.tenant_role()) in ('tenant_owner', 'tenant_admin')) or (partner_id = (select app.active_partner_id()) and (select app.partner_role()) = 'partner_owner'));
--> statement-breakpoint
create policy memberships_update on public.memberships for update to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.tenant_role()) in ('tenant_owner', 'tenant_admin')) or (partner_id = (select app.active_partner_id()) and (select app.partner_role()) = 'partner_owner'))
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.tenant_role()) in ('tenant_owner', 'tenant_admin')) or (partner_id = (select app.active_partner_id()) and (select app.partner_role()) = 'partner_owner'));
--> statement-breakpoint
create policy memberships_delete on public.memberships for delete to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.tenant_role()) in ('tenant_owner', 'tenant_admin')) or (partner_id = (select app.active_partner_id()) and (select app.partner_role()) = 'partner_owner'));
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- テナントの業務データ：自社の管理者だけ（書き込みは tenant_owner / tenant_admin）
-- ---------------------------------------------------------------------------
create policy members_tenant_select on public.members for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy members_tenant_insert on public.members for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy members_tenant_update on public.members for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy members_tenant_delete on public.members for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy groups_tenant_select on public.groups for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy groups_tenant_insert on public.groups for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy groups_tenant_update on public.groups for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy groups_tenant_delete on public.groups for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy group_members_tenant_select on public.group_members for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy group_members_tenant_insert on public.group_members for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy group_members_tenant_update on public.group_members for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy group_members_tenant_delete on public.group_members for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy policies_tenant_select on public.policies for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy policies_tenant_insert on public.policies for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy policies_tenant_update on public.policies for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy policies_tenant_delete on public.policies for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy policy_rules_tenant_select on public.policy_rules for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy policy_rules_tenant_insert on public.policy_rules for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy policy_rules_tenant_update on public.policy_rules for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy policy_rules_tenant_delete on public.policy_rules for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy deliveries_tenant_select on public.deliveries for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy deliveries_tenant_insert on public.deliveries for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy deliveries_tenant_update on public.deliveries for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy deliveries_tenant_delete on public.deliveries for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy delivery_targets_tenant_select on public.delivery_targets for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy delivery_targets_tenant_insert on public.delivery_targets for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy delivery_targets_tenant_update on public.delivery_targets for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy delivery_targets_tenant_delete on public.delivery_targets for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy enrollments_tenant_select on public.enrollments for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy enrollments_tenant_insert on public.enrollments for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy enrollments_tenant_update on public.enrollments for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy enrollments_tenant_delete on public.enrollments for delete to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy evidence_reports_tenant_select on public.evidence_reports for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy evidence_reports_tenant_insert on public.evidence_reports for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy evidence_reports_tenant_update on public.evidence_reports for update to app_user
  using (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint
create policy learning_events_tenant_select on public.learning_events for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- OEM（パートナー）：配信の一覧と、テナントが共有を許可した社内規定だけ
-- ---------------------------------------------------------------------------
create policy deliveries_partner_select on public.deliveries for select to app_user
  using (partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy policies_partner_select on public.policies for select to app_user
  using (partner_id = (select app.active_partner_id()) and shared_with_partner);
--> statement-breakpoint
create policy policy_rules_partner_select on public.policy_rules for select to app_user
  using (partner_id = (select app.active_partner_id())
         and exists (select 1 from public.policies p
                      where p.id = policy_id and p.shared_with_partner));
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- 受講者本人
-- ---------------------------------------------------------------------------
create policy members_self_select on public.members for select to app_user
  using (id = (select app.active_member_id()));
--> statement-breakpoint
create policy enrollments_self_select on public.enrollments for select to app_user
  using (member_id = (select app.active_member_id()));
--> statement-breakpoint
create policy enrollments_self_update on public.enrollments for update to app_user
  using (member_id = (select app.active_member_id()))
  with check (member_id = (select app.active_member_id()));
--> statement-breakpoint
create policy deliveries_self_select on public.deliveries for select to app_user
  using (id in (select e.delivery_id from public.enrollments e where e.member_id = (select app.active_member_id())));
--> statement-breakpoint
create policy learning_events_self_select on public.learning_events for select to app_user
  using (enrollment_id in (select e.id from public.enrollments e where e.member_id = (select app.active_member_id())));
--> statement-breakpoint
create policy learning_events_self_insert on public.learning_events for insert to app_user
  with check (tenant_id = (select app.learner_tenant_id())
              and enrollment_id in (select e.id from public.enrollments e where e.member_id = (select app.active_member_id())));
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- 教材：標準教材は全員、監修教材は同じパートナーの全員、自社版は自社と担当 OEM
--   書き込みは自社版（テナント管理者）と、担当パートナーの教材（OEM）だけ。標準教材は運営のみ
-- ---------------------------------------------------------------------------
create policy courses_select on public.courses for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null) or (tenant_id is null and partner_id = (select app.context_partner_id())) or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy courses_insert on public.courses for insert to app_user
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy courses_update on public.courses for update to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()))
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy courses_delete on public.courses for delete to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy course_versions_select on public.course_versions for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null) or (tenant_id is null and partner_id = (select app.context_partner_id())) or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy course_versions_insert on public.course_versions for insert to app_user
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy course_versions_update on public.course_versions for update to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()))
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy course_versions_delete on public.course_versions for delete to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy slides_select on public.slides for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null) or (tenant_id is null and partner_id = (select app.context_partner_id())) or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy slides_insert on public.slides for insert to app_user
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy slides_update on public.slides for update to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()))
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy slides_delete on public.slides for delete to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy quizzes_select on public.quizzes for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null) or (tenant_id is null and partner_id = (select app.context_partner_id())) or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id()) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy quizzes_insert on public.quizzes for insert to app_user
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy quizzes_update on public.quizzes for update to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()))
  with check ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
create policy quizzes_delete on public.quizzes for delete to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant())) or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
-- ---------------------------------------------------------------------------
-- 監査ログ：書けるのは自分の操作だけ。読めるのは自社の管理者と、OEM の自分の操作
-- ---------------------------------------------------------------------------
create policy audit_events_insert on public.audit_events for insert to app_user
  with check (actor_user_id is not distinct from (select app.current_user_id())
              and (tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id()) or partner_id = (select app.active_partner_id())));
--> statement-breakpoint
create policy audit_events_select on public.audit_events for select to app_user
  using ((tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()))
         or (partner_id = (select app.active_partner_id()) and (tenant_id is null or actor_user_id = (select app.current_user_id()))));
--> statement-breakpoint
-- 所有者ロールにも RLS を適用する（BYPASSRLS を持つロールは対象外）
alter table public.partners force row level security;
--> statement-breakpoint
alter table public.tenants force row level security;
--> statement-breakpoint
alter table public.memberships force row level security;
--> statement-breakpoint
alter table public.members force row level security;
--> statement-breakpoint
alter table public.groups force row level security;
--> statement-breakpoint
alter table public.group_members force row level security;
--> statement-breakpoint
alter table public.courses force row level security;
--> statement-breakpoint
alter table public.course_versions force row level security;
--> statement-breakpoint
alter table public.slides force row level security;
--> statement-breakpoint
alter table public.quizzes force row level security;
--> statement-breakpoint
alter table public.policies force row level security;
--> statement-breakpoint
alter table public.policy_rules force row level security;
--> statement-breakpoint
alter table public.deliveries force row level security;
--> statement-breakpoint
alter table public.delivery_targets force row level security;
--> statement-breakpoint
alter table public.enrollments force row level security;
--> statement-breakpoint
alter table public.learning_events force row level security;
--> statement-breakpoint
alter table public.evidence_reports force row level security;
--> statement-breakpoint
alter table public.audit_events force row level security;
