-- T14：教材の承認・版の管理・標準教材の監修の状態。AI の使用量の種類（教材生成／規定の抽出／本文の書き起こし）。

-- ---------------------------------------------------------------------------
-- AI の使用量：種類を分けて記録する。月の上限・連続実行の制限は「教材生成」だけを数える
-- ---------------------------------------------------------------------------
alter table public.ai_generations
  add column kind text not null default 'deck' check (kind in ('deck', 'policy_extract', 'policy_transcribe')),
  add column policy_id uuid references public.policies (id);
--> statement-breakpoint

-- 結果の書き込み（実行中 → 結果）を1回だけ許す。ほかに許すのは、生成結果から作った教材の版（course_version_id）を
-- 空から1回だけ書き込むことだけ。削除は禁止
create or replace function app.ai_generations_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'ai_generations is append-only (DELETE is not allowed)' using errcode = 'insufficient_privilege';
  end if;
  if new.id <> old.id or new.partner_id <> old.partner_id
     or new.tenant_id is distinct from old.tenant_id or new.user_id <> old.user_id
     or new.keyword <> old.keyword or new.created_at <> old.created_at
     or new.kind <> old.kind or new.policy_id is distinct from old.policy_id then
    raise exception 'ai_generations: these columns cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  if old.status = 'running' then
    return new;
  end if;
  if old.course_version_id is null and new.course_version_id is not null
     and (new.status, new.model, new.attempts, new.input_tokens, new.output_tokens, new.duration_ms, new.error, new.finished_at)
         is not distinct from
         (old.status, old.model, old.attempts, old.input_tokens, old.output_tokens, old.duration_ms, old.error, old.finished_at) then
    return new;
  end if;
  raise exception 'ai_generations: only the result of a running generation can be written once'
    using errcode = 'insufficient_privilege';
end
$$;
--> statement-breakpoint

create or replace function app.ai_generations_this_month(p_partner_id uuid, p_tenant_id uuid) returns integer
language sql stable security definer set search_path = ''
as $$
  select count(*)::integer from public.ai_generations g
   where g.partner_id = p_partner_id and g.tenant_id is not distinct from p_tenant_id
     and g.kind = 'deck' and g.status <> 'failed'
     and g.created_at >= (date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')
$$;
--> statement-breakpoint

create or replace function app.start_ai_generation(p_keyword text, p_model text, p_monthly_limit integer,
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

  perform pg_advisory_xact_lock(hashtext('isms.ai:' || coalesce(v_tenant, v_partner)::text));

  v_used := app.ai_generations_this_month(v_partner, v_tenant);
  if v_used >= p_monthly_limit then
    raise exception '今月の生成回数の上限（% 回）に達しました。来月まで生成できません', p_monthly_limit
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

-- 規定の抽出・書き起こしの使用量を、終わった結果として1行で記録する（自社の規定・編集権限のある管理者だけ）
create function app.record_ai_usage(p_kind text, p_policy_id uuid, p_label text, p_model text, p_status text,
                                    p_input_tokens integer, p_output_tokens integer, p_duration_ms integer, p_error text)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_tenant uuid := app.active_tenant_id();
  v_partner uuid;
  v_id uuid;
begin
  if p_kind not in ('policy_extract', 'policy_transcribe') then
    raise exception '種類が正しくありません' using errcode = '22023';
  end if;
  if p_status not in ('succeeded', 'failed', 'invalid_output') then
    raise exception '結果の種類が正しくありません' using errcode = '22023';
  end if;
  if v_user is null or v_tenant is null or not app.can_edit_tenant() then
    raise exception '記録する権限がありません' using errcode = '42501';
  end if;
  select p.partner_id into v_partner from public.policies p where p.id = p_policy_id and p.tenant_id = v_tenant;
  if v_partner is null then
    raise exception '規定が見つかりません' using errcode = '42501';
  end if;
  insert into public.ai_generations (partner_id, tenant_id, user_id, keyword, model, status, attempts,
                                     input_tokens, output_tokens, duration_ms, error, finished_at, kind, policy_id)
  values (v_partner, v_tenant, v_user, left(coalesce(nullif(btrim(p_label), ''), '社内規定'), 200), coalesce(nullif(p_model, ''), 'unknown'),
          p_status, 1, greatest(p_input_tokens, 0), greatest(p_output_tokens, 0), greatest(p_duration_ms, 0),
          left(p_error, 500), now(), p_kind, p_policy_id)
  returning id into v_id;
  return v_id;
end
$$;
--> statement-breakpoint

-- 生成結果から作った教材の版を、生成履歴に1回だけ書き込む（生成した本人・自社の版だけ）
create function app.link_ai_generation(p_id uuid, p_version_id uuid) returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.course_versions v
                  where v.id = p_version_id
                    and (v.tenant_id = app.active_tenant_id() or (v.tenant_id is null and v.partner_id = app.active_partner_id()))) then
    return false;
  end if;
  update public.ai_generations g set course_version_id = p_version_id
   where g.id = p_id and g.user_id = app.current_user_id() and g.kind = 'deck'
     and g.status = 'succeeded' and g.course_version_id is null;
  return found;
end
$$;
--> statement-breakpoint
revoke execute on function app.record_ai_usage(text, uuid, text, text, text, integer, integer, integer, text),
  app.link_ai_generation(uuid, uuid) from public;
--> statement-breakpoint
grant execute on function app.record_ai_usage(text, uuid, text, text, text, integer, integer, integer, text),
  app.link_ai_generation(uuid, uuid) to app_user;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- 教材の版：監修の状態。標準教材は次の3段階で扱う
--   AI下書き       = status 'draft'（配信できない。0000 の配信の確認で承認済みの版だけに限っている）
--   確認済み（監修前）= status 'approved' かつ supervision 'unsupervised'（運営が内容を確認。配信できる。画面に「監修前」）
--   監修済み       = status 'approved' かつ supervision 'supervised'（監修者の監修後に差し替えた版）
-- ---------------------------------------------------------------------------
alter table public.course_versions
  add column supervision text not null default 'unsupervised' check (supervision in ('unsupervised', 'supervised'));
--> statement-breakpoint

-- 承認した版の中身（スライド・クイズ）は、アプリ（app_user）からは変えられない。改訂は新しい版を作る。
-- 版そのものも、承認後に変えてよいのは「承認済み → 廃止」だけ。下書きでない版は削除できない。
-- 運営（DB の所有者）は標準教材の登録・差し替えのため対象外
create function app.course_content_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_status text;
begin
  if current_user <> 'app_user' then
    return coalesce(new, old);
  end if;
  select v.status into v_status from public.course_versions v
   where v.id = coalesce(new.course_version_id, old.course_version_id);
  if v_status is distinct from 'draft' then
    raise exception '承認済みの版の内容は変更できません。改訂するには新しい版を作ってください' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.course_version_id <> old.course_version_id then
    raise exception '別の版には移せません' using errcode = '42501';
  end if;
  return coalesce(new, old);
end
$$;
--> statement-breakpoint
create trigger slides_content_guard before insert or update or delete on public.slides
  for each row execute function app.course_content_guard();
--> statement-breakpoint
create trigger quizzes_content_guard before insert or update or delete on public.quizzes
  for each row execute function app.course_content_guard();
--> statement-breakpoint

create function app.course_versions_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'app_user' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception '承認済みの版は削除できません' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.supervision <> 'unsupervised' then
      raise exception '監修済みにできるのは運営だけです' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.supervision <> old.supervision then
    raise exception '監修の状態を変えられるのは運営だけです' using errcode = '42501';
  end if;
  if old.status = 'draft' then
    return new;
  end if;
  if old.status = 'approved' and new.status = 'retired'
     and (new.course_id, new.version_no, new.content_sha256, new.approved_at, new.approved_by)
         is not distinct from (old.course_id, old.version_no, old.content_sha256, old.approved_at, old.approved_by) then
    return new;
  end if;
  raise exception '承認済みの版は変更できません（廃止だけができます）' using errcode = '42501';
end
$$;
--> statement-breakpoint
create trigger course_versions_guard before insert or update or delete on public.course_versions
  for each row execute function app.course_versions_guard();
