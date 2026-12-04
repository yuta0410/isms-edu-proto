-- =============================================================================
-- ISMS教育資料管理ツール 初期スキーマ（T01）  DB：Neon（PostgreSQL 17）
--
-- 設計方針（SAAS_ARCHITECTURE_DESIGN.md §4、db/SCHEMA.md）
--   * 共有スキーマ + tenant_id + RLS。テナントスコープの表は必ず
--     (partner_id, tenant_id) を持ち、複合外部キーで「テナントは必ずその
--     パートナーに属する」「別テナントの行を参照できない」ことを DB が保証する。
--   * 教材（courses 系）だけは標準教材（Global）・監修教材（Partner）も
--     扱うため partner_id / tenant_id が NULL になり得る（scope 列で判別）。
--   * 認証は Better Auth。ユーザー・セッションは auth スキーマに置く。
--   * アプリは RLS を無視できない専用ロール app_user で接続し、
--     トランザクションごとに set_config('app.user_id', ..., true) などで
--     「誰が・どのテナントとして」操作しているかを渡す（app.current_*()）。
--   * RLS は本マイグレーションで全表「有効化のみ（ポリシーなし＝全拒否）」。
--     ロール別ポリシーと force row level security は T02 で追加する。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- アプリ専用ロール（ログイン可否・パスワードは scripts/db/setup-app-role.ts で設定）
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select from pg_roles where rolname = 'app_user') then
    create role app_user nologin nobypassrls noinherit;
  end if;
end;
$$;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- リクエストの文脈（set_config で渡された値を読む）
-- -----------------------------------------------------------------------------
create schema app;
--> statement-breakpoint

create function app.setting_uuid(name text) returns uuid
language sql stable
set search_path = ''
as $$ select nullif(current_setting(name, true), '')::uuid $$;
--> statement-breakpoint

-- ログイン中の管理者（auth.users.id）
create function app.current_user_id() returns uuid
language sql stable set search_path = '' as $$ select app.setting_uuid('app.user_id') $$;
--> statement-breakpoint
-- 操作対象のテナント（memberships で検証した後にアプリが設定する）
create function app.current_tenant_id() returns uuid
language sql stable set search_path = '' as $$ select app.setting_uuid('app.tenant_id') $$;
--> statement-breakpoint
-- 操作対象のパートナー
create function app.current_partner_id() returns uuid
language sql stable set search_path = '' as $$ select app.setting_uuid('app.partner_id') $$;
--> statement-breakpoint
-- 受講者として操作しているときの members.id（T06 のマジックリンク）
create function app.current_member_id() returns uuid
language sql stable set search_path = '' as $$ select app.setting_uuid('app.member_id') $$;
--> statement-breakpoint

-- -----------------------------------------------------------------------------
-- 共通トリガー関数
-- -----------------------------------------------------------------------------

-- updated_at を自動更新する
create function app.set_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
--> statement-breakpoint

-- 追記専用テーブル（監査ログ・学習ログ）の UPDATE / DELETE を禁止する
create function app.forbid_mutation() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only (% is not allowed)', tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end;
$$;
--> statement-breakpoint

-- =============================================================================
-- 認証（Better Auth）：auth.users / sessions / accounts / verifications
--   Better Auth 側の設定：advanced.database.generateId = "uuid"、usePlural
-- =============================================================================
create schema auth;
--> statement-breakpoint

create table auth.users (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  email           text not null unique,
  email_verified  boolean not null default false,
  image           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
--> statement-breakpoint

create table auth.sessions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  token       text not null unique,
  expires_at  timestamptz not null,
  ip_address  text,
  user_agent  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
--> statement-breakpoint
create index sessions_user_idx on auth.sessions (user_id);
--> statement-breakpoint

create table auth.accounts (
  id                        uuid primary key default gen_random_uuid(),
  user_id                   uuid not null references auth.users (id) on delete cascade,
  account_id                text not null,
  provider_id               text not null,   -- メール＋パスワードは 'credential'
  access_token              text,
  refresh_token             text,
  id_token                  text,
  access_token_expires_at   timestamptz,
  refresh_token_expires_at  timestamptz,
  scope                     text,
  password                  text,            -- ハッシュ値
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);
--> statement-breakpoint
create index accounts_user_idx on auth.accounts (user_id);
--> statement-breakpoint

create table auth.verifications (
  id          uuid primary key default gen_random_uuid(),
  identifier  text not null,
  value       text not null,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
--> statement-breakpoint
create index verifications_identifier_idx on auth.verifications (identifier);
--> statement-breakpoint

-- =============================================================================
-- 組織階層：partners → tenants
-- =============================================================================

create table public.partners (
  id            uuid primary key default gen_random_uuid(),
  slug          text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]*$'),
  display_name  text not null,                -- 会社名（例：E&Nコンサルティング株式会社）
  brand_name    text not null,                -- テナントに見せるサービス名
  is_demo       boolean not null default false, -- デモ用データ（T22 で本番と分ける）
  status        text not null default 'active'
                check (status in ('active', 'suspended', 'terminated')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
--> statement-breakpoint

create table public.tenants (
  id                   uuid primary key default gen_random_uuid(),
  partner_id           uuid not null references public.partners (id),
  slug                 text not null check (slug ~ '^[a-z0-9][a-z0-9-]*$'),
  display_name         text not null,
  industry             text,
  plan_code            text not null default 'standard'
                       check (plan_code in ('light', 'standard', 'premium')),
  status               text not null default 'active'
                       check (status in ('trial', 'active', 'suspended', 'offboarding', 'deleted')),
  employee_count       integer check (employee_count >= 0),
  contract_started_on  date,
  contract_renewal_on  date,
  audit_due_on         date,                  -- 次回審査予定日
  audit_type           text,                  -- 例：ISMS 定期審査
  pass_rate            smallint not null default 80
                       check (pass_rate between 0 and 100), -- クイズ合格基準（%）
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (partner_id, slug),
  unique (partner_id, id)                     -- 複合FKの参照先
);
--> statement-breakpoint

-- =============================================================================
-- 管理者アカウントの所属と役割
--   受講者は memberships ではなく members で表す（T06 のマジックリンクで認証）
-- =============================================================================

create table public.memberships (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  scope_type  text not null check (scope_type in ('platform', 'partner', 'tenant')),
  partner_id  uuid references public.partners (id),
  tenant_id   uuid,
  role        text not null check (role in (
                'platform_admin', 'platform_support',
                'partner_owner', 'partner_consultant',
                'tenant_owner', 'tenant_admin', 'tenant_viewer')),
  status      text not null default 'invited'
              check (status in ('invited', 'active', 'disabled')),
  invited_by  uuid references auth.users (id) on delete set null,
  invited_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  -- スコープと ID の組み合わせ、スコープとロールの組み合わせを固定する
  check (
    (scope_type = 'platform' and partner_id is null and tenant_id is null
       and role in ('platform_admin', 'platform_support'))
    or (scope_type = 'partner' and partner_id is not null and tenant_id is null
       and role in ('partner_owner', 'partner_consultant'))
    or (scope_type = 'tenant' and partner_id is not null and tenant_id is not null
       and role in ('tenant_owner', 'tenant_admin', 'tenant_viewer'))
  ),
  unique nulls not distinct (user_id, partner_id, tenant_id)
);
--> statement-breakpoint
create index memberships_tenant_idx on public.memberships (tenant_id);
--> statement-breakpoint

-- =============================================================================
-- 受講者・グループ
-- =============================================================================

create table public.members (
  id              uuid primary key default gen_random_uuid(),
  partner_id      uuid not null,
  tenant_id       uuid not null,
  user_id         uuid references auth.users (id) on delete set null, -- 管理者が受講者を兼ねる場合
  name            text not null,
  email           text,                       -- メールを持たない職員もいるため任意
  employee_code   text,                       -- 社員番号（任意）
  department      text,
  status          text not null default 'invited'
                  check (status in ('invited', 'active', 'inactive')),
  invited_at      timestamptz,
  last_access_at  timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  unique (tenant_id, id),
  check (email is null or email ~ '^[^@\s]+@[^@\s]+$')
);
--> statement-breakpoint
create unique index members_tenant_email_key on public.members (tenant_id, lower(email)) where email is not null;
--> statement-breakpoint
create unique index members_tenant_employee_code_key on public.members (tenant_id, employee_code) where employee_code is not null;
--> statement-breakpoint
create unique index members_user_key on public.members (tenant_id, user_id) where user_id is not null;
--> statement-breakpoint

-- kind = 'all' のグループ（全社員）は、有効な受講者全員を暗黙に含む
create table public.groups (
  id          uuid primary key default gen_random_uuid(),
  partner_id  uuid not null,
  tenant_id   uuid not null,
  name        text not null,
  kind        text not null default 'custom' check (kind in ('all', 'custom')),
  created_at  timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  unique (tenant_id, name),
  unique (tenant_id, id)
);
--> statement-breakpoint
create unique index groups_one_all_per_tenant on public.groups (tenant_id) where kind = 'all';
--> statement-breakpoint

create table public.group_members (
  partner_id  uuid not null,
  tenant_id   uuid not null,
  group_id    uuid not null,
  member_id   uuid not null,
  created_at  timestamptz not null default now(),
  primary key (group_id, member_id),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, group_id)  references public.groups (tenant_id, id) on delete cascade,
  foreign key (tenant_id, member_id) references public.members (tenant_id, id) on delete cascade
);
--> statement-breakpoint
create index group_members_member_idx on public.group_members (tenant_id, member_id);
--> statement-breakpoint

-- =============================================================================
-- 教材：courses → course_versions → slides / quizzes
--   scope = standard（標準・全体共通）/ partner（監修）/ tenant（自社版）
-- =============================================================================

create table public.courses (
  id                 uuid primary key default gen_random_uuid(),
  scope              text not null check (scope in ('standard', 'partner', 'tenant')),
  partner_id         uuid references public.partners (id),
  tenant_id          uuid,
  slug               text not null check (slug ~ '^[a-z0-9][a-z0-9-]*$'),
  title              text not null,
  description        text not null default '',
  keyword            text not null default '',
  estimated_minutes  smallint not null default 10 check (estimated_minutes between 1 and 180),
  source_course_id   uuid references public.courses (id),  -- 系譜：元にした教材
  source_version_id  uuid,                                 -- 系譜：元にした版（FKは下で追加）
  current_version_id uuid,                                 -- 最新の承認済み版（FKは下で追加）
  created_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  archived_at        timestamptz,
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  check (
    (scope = 'standard' and partner_id is null and tenant_id is null)
    or (scope = 'partner' and partner_id is not null and tenant_id is null)
    or (scope = 'tenant' and partner_id is not null and tenant_id is not null)
  ),
  unique nulls not distinct (partner_id, tenant_id, slug)
);
--> statement-breakpoint
create index courses_tenant_idx on public.courses (tenant_id);
--> statement-breakpoint
create index courses_partner_idx on public.courses (partner_id);
--> statement-breakpoint

create table public.course_versions (
  id                 uuid primary key default gen_random_uuid(),
  course_id          uuid not null references public.courses (id) on delete cascade,
  partner_id         uuid,          -- courses から自動コピー（RLS 用の非正規化）
  tenant_id          uuid,          -- 同上
  version_no         integer not null check (version_no >= 1),
  status             text not null default 'draft'
                     check (status in ('draft', 'approved', 'retired')),
  change_note        text not null default '',
  generated_by       text not null default 'manual' check (generated_by in ('ai', 'manual', 'seed')),
  applied_policy_id  uuid,          -- 反映した社内規定（FKは下で追加）
  content_sha256     text check (content_sha256 ~ '^[0-9a-f]{64}$'), -- 承認時に確定
  created_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  approved_by        uuid references auth.users (id) on delete set null,
  approved_at        timestamptz,
  unique (course_id, version_no),
  check (status = 'draft' or approved_at is not null)
);
--> statement-breakpoint
create index course_versions_tenant_idx on public.course_versions (tenant_id);
--> statement-breakpoint

alter table public.courses
  add constraint courses_current_version_fk
    foreign key (current_version_id) references public.course_versions (id) on delete set null,
  add constraint courses_source_version_fk
    foreign key (source_version_id) references public.course_versions (id) on delete set null;
--> statement-breakpoint

create table public.slides (
  id                 uuid primary key default gen_random_uuid(),
  course_version_id  uuid not null references public.course_versions (id) on delete cascade,
  partner_id         uuid,       -- course_versions から自動コピー
  tenant_id          uuid,       -- 同上
  position           smallint not null check (position >= 1),
  title              text not null,
  bullets            text[] not null default '{}',
  narration          text not null default '',
  layout             text,       -- 動画・表示用のスライド部品の種類（V01 / T10 で値を確定）
  visual             jsonb,      -- 図解・3D部品の指定（V01）
  emphasis           jsonb,      -- 自社規定の強調（規定ID・条番号・強調文）
  sources            jsonb not null default '[]'::jsonb, -- 出典（T12）
  unique (course_version_id, position)
);
--> statement-breakpoint

create table public.quizzes (
  id                   uuid primary key default gen_random_uuid(),
  course_version_id    uuid not null references public.course_versions (id) on delete cascade,
  partner_id           uuid,
  tenant_id            uuid,
  position             smallint not null check (position >= 1),
  question             text not null,
  options              text[] not null check (cardinality(options) between 2 and 6),
  answer_index         smallint not null check (answer_index >= 0),
  explanation          text,
  option_explanations  text[],   -- 選択肢ごとの解説（T11）
  category             text,     -- 弱点分析用カテゴリ（T11）
  unique (course_version_id, position),
  check (answer_index < cardinality(options)),
  check (option_explanations is null or cardinality(option_explanations) = cardinality(options))
);
--> statement-breakpoint

-- 版・スライド・クイズの partner_id / tenant_id を親から自動で埋める
create function app.inherit_course_scope() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_table_name = 'course_versions' then
    select c.partner_id, c.tenant_id into new.partner_id, new.tenant_id
      from public.courses c where c.id = new.course_id;
  else
    select v.partner_id, v.tenant_id into new.partner_id, new.tenant_id
      from public.course_versions v where v.id = new.course_version_id;
  end if;
  return new;
end;
$$;
--> statement-breakpoint

create trigger course_versions_inherit_scope before insert or update of course_id
  on public.course_versions for each row execute function app.inherit_course_scope();
--> statement-breakpoint
create trigger slides_inherit_scope before insert or update of course_version_id
  on public.slides for each row execute function app.inherit_course_scope();
--> statement-breakpoint
create trigger quizzes_inherit_scope before insert or update of course_version_id
  on public.quizzes for each row execute function app.inherit_course_scope();
--> statement-breakpoint

-- =============================================================================
-- 社内規定：policies → policy_rules
-- =============================================================================

create table public.policies (
  id                   uuid primary key default gen_random_uuid(),
  partner_id           uuid not null,
  tenant_id            uuid not null,
  title                text not null,
  file_name            text not null,
  storage_path         text,          -- ファイルの保存先（T13 / T23 で確定）
  file_sha256          text check (file_sha256 ~ '^[0-9a-f]{64}$'),
  status               text not null default 'uploaded'
                       check (status in ('uploaded', 'extracting', 'review', 'active', 'archived', 'failed')),
  shared_with_partner  boolean not null default false, -- OEM との共有（初期値 OFF）
  extracted_text       text,
  uploaded_by          uuid references auth.users (id) on delete set null,
  uploaded_at          timestamptz not null default now(),
  activated_at         timestamptz,
  updated_at           timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  unique (tenant_id, id)
);
--> statement-breakpoint

create table public.policy_rules (
  id              uuid primary key default gen_random_uuid(),
  partner_id      uuid not null,
  tenant_id       uuid not null,
  policy_id       uuid not null,
  position        smallint not null default 1,
  category        text not null,     -- 例：パスワード
  value           text not null,     -- 例：12文字以上を必須
  article_ref     text,              -- 条番号（例：第4条第2項）
  match_keywords  text[] not null default '{}',
  highlight       text,              -- スライド内の強調文
  source_excerpt  text,              -- 抽出元の条文（確認画面で表示）
  status          text not null default 'pending'
                  check (status in ('pending', 'active', 'disabled')),
  reviewed_by     uuid references auth.users (id) on delete set null,
  reviewed_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, policy_id) references public.policies (tenant_id, id) on delete cascade
);
--> statement-breakpoint
create index policy_rules_policy_idx on public.policy_rules (tenant_id, policy_id);
--> statement-breakpoint

alter table public.course_versions
  add constraint course_versions_applied_policy_fk
    foreign key (applied_policy_id) references public.policies (id) on delete set null;
--> statement-breakpoint

-- =============================================================================
-- 配信・受講
-- =============================================================================

create table public.deliveries (
  id                 uuid primary key default gen_random_uuid(),
  partner_id         uuid not null,
  tenant_id          uuid not null,
  course_version_id  uuid not null references public.course_versions (id),
  title              text not null,     -- 配信時点の教材名（版のスナップショット）
  due_on             date not null,
  auto_remind        boolean not null default true,
  channels           text[] not null default '{email}'
                     check (channels <@ array['email', 'line', 'slack']),
  status             text not null default 'active'
                     check (status in ('scheduled', 'active', 'closed', 'cancelled')),
  distributed_at     timestamptz not null default now(),
  created_by         uuid references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  unique (tenant_id, id)
);
--> statement-breakpoint
create index deliveries_tenant_due_idx on public.deliveries (tenant_id, due_on);
--> statement-breakpoint

-- 配信できるのは「承認済みの版」で、かつそのテナントが使える教材
-- （標準教材・同じパートナーの監修教材・自社の教材）だけ
create function app.check_delivery_course_version() returns trigger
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
  return new;
end;
$$;
--> statement-breakpoint

create trigger deliveries_check_course_version before insert or update of course_version_id
  on public.deliveries for each row execute function app.check_delivery_course_version();
--> statement-breakpoint

create table public.delivery_targets (
  id           uuid primary key default gen_random_uuid(),
  partner_id   uuid not null,
  tenant_id    uuid not null,
  delivery_id  uuid not null,
  group_id     uuid not null,
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, delivery_id) references public.deliveries (tenant_id, id) on delete cascade,
  foreign key (tenant_id, group_id) references public.groups (tenant_id, id),
  unique (delivery_id, group_id)
);
--> statement-breakpoint

create table public.enrollments (
  id                uuid primary key default gen_random_uuid(),
  partner_id        uuid not null,
  tenant_id         uuid not null,
  delivery_id       uuid not null,
  member_id         uuid not null,
  status            text not null default 'not_started'
                    check (status in ('not_started', 'in_progress', 'completed')),
  last_slide_index  smallint not null default 0 check (last_slide_index >= 0), -- 閲覧済みの最大スライド番号
  attempt_count     smallint not null default 0 check (attempt_count >= 0),    -- テストの受験回数
  score_rate        smallint check (score_rate between 0 and 100),
  passed            boolean,
  started_at        timestamptz,
  completed_at      timestamptz,
  last_reminded_at  timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, delivery_id) references public.deliveries (tenant_id, id) on delete cascade,
  foreign key (tenant_id, member_id) references public.members (tenant_id, id),
  unique (delivery_id, member_id),
  unique (tenant_id, id),
  check ((status = 'completed') = (completed_at is not null))
);
--> statement-breakpoint
create index enrollments_tenant_status_idx on public.enrollments (tenant_id, status);
--> statement-breakpoint
create index enrollments_member_idx on public.enrollments (tenant_id, member_id);
--> statement-breakpoint

-- 学習ログ（追記専用）：スライド閲覧・滞在秒数・回答・修了・動画の視聴
create table public.learning_events (
  id             bigint generated always as identity primary key,
  partner_id     uuid not null,
  tenant_id      uuid not null,
  enrollment_id  uuid not null,
  event_type     text not null check (event_type in (
                   'course_start', 'slide_view', 'quiz_answer', 'quiz_submit',
                   'course_complete', 'video_play', 'video_pause', 'video_progress')),
  slide_index    smallint check (slide_index >= 1),
  duration_sec   integer check (duration_sec >= 0),
  payload        jsonb not null default '{}'::jsonb,
  occurred_at    timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, enrollment_id) references public.enrollments (tenant_id, id)
);
--> statement-breakpoint
create index learning_events_enrollment_idx on public.learning_events (tenant_id, enrollment_id, occurred_at);
--> statement-breakpoint

-- =============================================================================
-- 証跡・監査ログ
-- =============================================================================

create table public.evidence_reports (
  id                uuid primary key default gen_random_uuid(),
  partner_id        uuid not null,
  tenant_id         uuid not null,
  report_no         text not null unique,      -- 文書番号（PDFに印字）
  title             text not null,
  filters           jsonb not null default '{}'::jsonb, -- 期間・教材・グループ
  snapshot          jsonb not null,            -- 出力時点のデータを凍結保存
  snapshot_sha256   text not null check (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_sha256        text check (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_storage_path  text,
  verify_token      text not null unique
                    default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), -- 検証URL用（推測不能な64桁）
  issued_by         uuid references auth.users (id) on delete set null,
  issued_at         timestamptz not null default now(),
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id)
);
--> statement-breakpoint
create index evidence_reports_tenant_idx on public.evidence_reports (tenant_id, issued_at desc);
--> statement-breakpoint

-- 監査ログ（追記専用）：ログイン、配信、教材の承認、証跡の出力、規定のアップロード など
create table public.audit_events (
  id             bigint generated always as identity primary key,
  occurred_at    timestamptz not null default now(),
  actor_user_id  uuid,              -- FKなし：ユーザー削除後も記録を変えない
  actor_label    text,              -- 表示用（削除済みユーザーでも残す）
  partner_id     uuid references public.partners (id),
  tenant_id      uuid,
  action         text not null,     -- 例：delivery.create / course_version.approve
  target_type    text,
  target_id      text,
  metadata       jsonb not null default '{}'::jsonb,
  ip             inet,
  user_agent     text,
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id)
);
--> statement-breakpoint
create index audit_events_tenant_idx on public.audit_events (tenant_id, occurred_at desc);
--> statement-breakpoint
create index audit_events_partner_idx on public.audit_events (partner_id, occurred_at desc);
--> statement-breakpoint

-- =============================================================================
-- トリガー：updated_at・追記専用
-- =============================================================================

create trigger users_updated_at         before update on auth.users           for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger sessions_updated_at      before update on auth.sessions        for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger accounts_updated_at      before update on auth.accounts        for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger verifications_updated_at before update on auth.verifications   for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger partners_updated_at      before update on public.partners      for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger tenants_updated_at       before update on public.tenants       for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger memberships_updated_at   before update on public.memberships   for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger members_updated_at       before update on public.members       for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger courses_updated_at       before update on public.courses       for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger policies_updated_at      before update on public.policies      for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger policy_rules_updated_at  before update on public.policy_rules  for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger deliveries_updated_at    before update on public.deliveries    for each row execute function app.set_updated_at();
--> statement-breakpoint
create trigger enrollments_updated_at   before update on public.enrollments   for each row execute function app.set_updated_at();
--> statement-breakpoint

create trigger learning_events_append_only before update or delete on public.learning_events
  for each row execute function app.forbid_mutation();
--> statement-breakpoint
create trigger audit_events_append_only before update or delete on public.audit_events
  for each row execute function app.forbid_mutation();
--> statement-breakpoint
create trigger evidence_reports_no_delete before delete on public.evidence_reports
  for each row execute function app.forbid_mutation();
--> statement-breakpoint

-- =============================================================================
-- RLS：public の全表で有効化（ポリシー未定義＝app_user からは全拒否）
--   ロール別ポリシーと force row level security は T02 で追加する
--   auth スキーマは Better Auth がログイン前に読むため RLS の対象外
-- =============================================================================

alter table public.partners          enable row level security;
--> statement-breakpoint
alter table public.tenants           enable row level security;
--> statement-breakpoint
alter table public.memberships       enable row level security;
--> statement-breakpoint
alter table public.members           enable row level security;
--> statement-breakpoint
alter table public.groups            enable row level security;
--> statement-breakpoint
alter table public.group_members     enable row level security;
--> statement-breakpoint
alter table public.courses           enable row level security;
--> statement-breakpoint
alter table public.course_versions   enable row level security;
--> statement-breakpoint
alter table public.slides            enable row level security;
--> statement-breakpoint
alter table public.quizzes           enable row level security;
--> statement-breakpoint
alter table public.policies          enable row level security;
--> statement-breakpoint
alter table public.policy_rules      enable row level security;
--> statement-breakpoint
alter table public.deliveries        enable row level security;
--> statement-breakpoint
alter table public.delivery_targets  enable row level security;
--> statement-breakpoint
alter table public.enrollments       enable row level security;
--> statement-breakpoint
alter table public.learning_events   enable row level security;
--> statement-breakpoint
alter table public.evidence_reports  enable row level security;
--> statement-breakpoint
alter table public.audit_events      enable row level security;
--> statement-breakpoint

-- =============================================================================
-- app_user の権限
-- =============================================================================

grant usage on schema public, app, auth to app_user;
--> statement-breakpoint
grant execute on all functions in schema app to app_user;
--> statement-breakpoint
grant select, insert, update, delete on all tables in schema auth to app_user;
--> statement-breakpoint
grant select, insert, update, delete on all tables in schema public to app_user;
--> statement-breakpoint
grant usage, select on all sequences in schema public to app_user;
--> statement-breakpoint
-- 追記専用・削除禁止の表は権限でも絞る（トリガーと二重化）
revoke update, delete on public.learning_events, public.audit_events from app_user;
--> statement-breakpoint
revoke delete on public.evidence_reports from app_user;
--> statement-breakpoint
-- 以後のマイグレーションで作る表にも同じ権限を付ける
alter default privileges in schema public grant select, insert, update, delete on tables to app_user;
--> statement-breakpoint
alter default privileges in schema public grant usage, select on sequences to app_user;
--> statement-breakpoint
