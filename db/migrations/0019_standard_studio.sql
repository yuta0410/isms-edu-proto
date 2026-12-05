-- =============================================================================
-- 0019 教材スタジオ（OEM）で作った教材を、標準教材（全社共通）として画面から保存・承認する
--
-- 1. 標準教材を画面から扱えるのは「運営」＝パートナーの管理者（partner_owner）だけ（app.can_manage_standard）
--    これまで標準教材は DB の所有者ロール（scripts/ops/standard-courses.ts）でしか書けなかった
-- 2. 共有の教材（標準教材・監修教材）の承認前の下書きは、各社の管理者・受講者から見えないようにする
--    （これまでは一覧で隠していただけで、版の ID が分かれば読めた）
--    標準教材の下書きは運営だけ、監修教材の下書きは担当パートナーだけが見える
-- 3. 作るときに選んだもの（スライド／動画／スライドと動画）を版に残し、承認したときに動画の書き出しを依頼する
--    （教材ライブラリから承認しても同じ。スライドだけの版も、あとから「動画にする」で動画にできる）
-- 承認済みの版の中身を変えられない・承認済みの版を消せない作り（0007 のトリガー）はそのまま。
-- 監修済みにできるのは、これまでどおり DB の所有者（運営のスクリプト）だけ
-- =============================================================================
alter table public.course_versions
  add column output_kind text not null default 'slides' check (output_kind in ('slides', 'video', 'both'));
--> statement-breakpoint
create function app.can_manage_standard() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(app.active_partner_id() is not null and app.partner_role() = 'partner_owner', false)
$$;
--> statement-breakpoint
revoke execute on function app.can_manage_standard() from public;
--> statement-breakpoint
grant execute on function app.can_manage_standard() to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 見える範囲（select）：共有の教材の承認前の下書きを、各社・受講者から隠す
-- ---------------------------------------------------------------------------
drop policy courses_select on public.courses;
--> statement-breakpoint
create policy courses_select on public.courses for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null
          and (current_version_id is not null or (select app.can_manage_standard())))
      or (tenant_id is null and partner_id = (select app.context_partner_id()) and current_version_id is not null)
      or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id())
      or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
drop policy course_versions_select on public.course_versions;
--> statement-breakpoint
create policy course_versions_select on public.course_versions for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null
          and (status <> 'draft' or (select app.can_manage_standard())))
      or (tenant_id is null and partner_id = (select app.context_partner_id()) and status <> 'draft')
      or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id())
      or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
drop policy slides_select on public.slides;
--> statement-breakpoint
create policy slides_select on public.slides for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null
          and ((select app.can_manage_standard())
               or exists (select 1 from public.course_versions v where v.id = course_version_id and v.status <> 'draft')))
      or (tenant_id is null and partner_id = (select app.context_partner_id())
          and exists (select 1 from public.course_versions v where v.id = course_version_id and v.status <> 'draft'))
      or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id())
      or partner_id = (select app.active_partner_id()));
--> statement-breakpoint
drop policy quizzes_select on public.quizzes;
--> statement-breakpoint
create policy quizzes_select on public.quizzes for select to app_user
  using ((partner_id is null and tenant_id is null and (select app.context_partner_id()) is not null
          and ((select app.can_manage_standard())
               or exists (select 1 from public.course_versions v where v.id = course_version_id and v.status <> 'draft')))
      or (tenant_id is null and partner_id = (select app.context_partner_id())
          and exists (select 1 from public.course_versions v where v.id = course_version_id and v.status <> 'draft'))
      or tenant_id = (select app.active_tenant_id()) or tenant_id = (select app.learner_tenant_id())
      or partner_id = (select app.active_partner_id()));
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 書き込み：標準教材は運営（app.can_manage_standard）だけ。既存のポリシーに足す（どれかを満たせばよい）
-- ---------------------------------------------------------------------------
create policy courses_standard_insert on public.courses for insert to app_user
  with check (scope = 'standard' and partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy courses_standard_update on public.courses for update to app_user
  using (scope = 'standard' and partner_id is null and tenant_id is null and (select app.can_manage_standard()))
  with check (scope = 'standard' and partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy course_versions_standard_insert on public.course_versions for insert to app_user
  with check (partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy course_versions_standard_update on public.course_versions for update to app_user
  using (partner_id is null and tenant_id is null and (select app.can_manage_standard()))
  with check (partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy course_versions_standard_delete on public.course_versions for delete to app_user
  using (partner_id is null and tenant_id is null and status = 'draft' and (select app.can_manage_standard()));
--> statement-breakpoint
create policy slides_standard_insert on public.slides for insert to app_user
  with check (partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy slides_standard_update on public.slides for update to app_user
  using (partner_id is null and tenant_id is null and (select app.can_manage_standard()))
  with check (partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy slides_standard_delete on public.slides for delete to app_user
  using (partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy quizzes_standard_insert on public.quizzes for insert to app_user
  with check (partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy quizzes_standard_update on public.quizzes for update to app_user
  using (partner_id is null and tenant_id is null and (select app.can_manage_standard()))
  with check (partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint
create policy quizzes_standard_delete on public.quizzes for delete to app_user
  using (partner_id is null and tenant_id is null and (select app.can_manage_standard()));
--> statement-breakpoint

-- 生成履歴と保存した版をつなぐ：運営が教材スタジオで作って標準教材として保存した版もつなげる
create or replace function app.link_ai_generation(p_id uuid, p_version_id uuid) returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.course_versions v
                  where v.id = p_version_id
                    and (v.tenant_id = app.active_tenant_id()
                         or (v.tenant_id is null and v.partner_id = app.active_partner_id())
                         or (v.tenant_id is null and v.partner_id is null and app.can_manage_standard()))) then
    return false;
  end if;
  update public.ai_generations g set course_version_id = p_version_id
   where g.id = p_id and g.user_id = app.current_user_id() and g.kind = 'deck'
     and g.status = 'succeeded' and g.course_version_id is null;
  return found;
end
$$;
