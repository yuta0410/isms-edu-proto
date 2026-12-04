-- =============================================================================
-- T07：メールの送信履歴と、1日の送信上限・自動リマインド
--
-- - mail_logs は追記専用（変更・削除はトリガーと権限で禁止）。証跡にも使う
-- - 見えるのは会社の管理者だけ（OEM は受講者個人の行を見ない方針どおり見えない）
-- - 1日の送信上限（Resend の無料プランは1日100通）は日本時間の0時区切りで、全社の合計で数える。
--   上限の数はアプリの環境変数（MAIL_DAILY_LIMIT）から渡す
-- - 自動リマインド（受講期限の3日前から当日まで、未受講者に1回）はログイン前の処理
--   （定期実行）から呼ぶため、SECURITY DEFINER の関数で行う
-- =============================================================================
create table public.mail_logs (
  id           uuid primary key default gen_random_uuid(),
  partner_id   uuid not null,
  tenant_id    uuid not null,
  delivery_id  uuid,
  member_id    uuid,
  kind         text not null check (kind in ('delivery', 'auto_reminder', 'manual_reminder', 'link_request')),
  to_address   text,
  provider_id  text,          -- Resend のメールID
  status       text not null check (status in ('sent', 'failed', 'skipped_no_email', 'skipped_quota')),
  error        text,
  created_at   timestamptz not null default now(), -- 送信日時（送れなかった行は判定した日時）
  foreign key (partner_id, tenant_id) references public.tenants (partner_id, id),
  foreign key (tenant_id, delivery_id) references public.deliveries (tenant_id, id),
  foreign key (tenant_id, member_id) references public.members (tenant_id, id)
);
--> statement-breakpoint
create index mail_logs_created_idx on public.mail_logs (created_at);
--> statement-breakpoint
create index mail_logs_delivery_idx on public.mail_logs (delivery_id, member_id);
--> statement-breakpoint
create trigger mail_logs_append_only before update or delete on public.mail_logs
  for each row execute function app.forbid_mutation();
--> statement-breakpoint
revoke update, delete on public.mail_logs from app_user;
--> statement-breakpoint
alter table public.mail_logs enable row level security;
--> statement-breakpoint
alter table public.mail_logs force row level security;
--> statement-breakpoint
create policy mail_logs_tenant_select on public.mail_logs for select to app_user
  using (tenant_id = (select app.active_tenant_id()));
--> statement-breakpoint
create policy mail_logs_tenant_insert on public.mail_logs for insert to app_user
  with check (tenant_id = (select app.active_tenant_id()) and (select app.can_edit_tenant()));
--> statement-breakpoint

-- 今日（日本時間）送った通数（全社の合計。上限の判定にだけ使い、明細は返さない）
create function app.mail_sent_today() returns integer
language sql stable security definer set search_path = ''
as $$
  select count(*)::int from public.mail_logs
   where status = 'sent'
     and created_at >= ((now() at time zone 'Asia/Tokyo')::date)::timestamp at time zone 'Asia/Tokyo'
$$;
--> statement-breakpoint

-- 送信枠の確保。同時に配信・リマインドが走っても上限を超えないよう、トランザクションの間は順番待ちにする
create function app.lock_mail_quota() returns void
language sql volatile security definer set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtext('isms.mail_quota'))
$$;
--> statement-breakpoint

-- 自動リマインドの対象を選び、受講リンクを発行して返す（送信は呼び出し側）。
-- 対象：受講期限の3日前〜当日、自動リマインドが有効、配信から1日以上たっている、未修了、
--       有効な受講者でメールあり、この配信の自動リマインドをまだ送っていない
-- 今日の残り枠（p_limit − 今日の送信数）を超える分は送らず、skipped_quota を記録する
create function app.prepare_auto_reminders(p_limit integer, p_token_hashes text[])
returns table (token_hash text, partner_id uuid, tenant_id uuid, delivery_id uuid, member_id uuid,
               to_address text, member_name text, tenant_name text, title text, due_on date, expires_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r record;
  v_today date := (now() at time zone 'Asia/Tokyo')::date;
  v_left integer;
  i integer := 0;
begin
  perform app.lock_mail_quota();
  v_left := least(greatest(p_limit - app.mail_sent_today(), 0), coalesce(cardinality(p_token_hashes), 0));
  for r in
    select d.partner_id, d.tenant_id, d.id as delivery_id, m.id as member_id, m.email, m.name,
           t.display_name, d.title, d.due_on
      from public.deliveries d
      join public.enrollments e on e.delivery_id = d.id
      join public.members m on m.id = e.member_id
      join public.tenants t on t.id = d.tenant_id
     where d.status = 'active' and d.auto_remind
       and d.due_on between v_today and v_today + 3
       and d.distributed_at < now() - interval '1 day'
       and e.status <> 'completed'
       and m.status <> 'inactive' and m.email is not null
       and t.status in ('trial', 'active')
       and not exists (select 1 from public.mail_logs l
                        where l.delivery_id = d.id and l.member_id = m.id
                          and l.kind = 'auto_reminder' and l.status = 'sent')
     order by d.due_on, d.tenant_id, m.name
  loop
    if i >= v_left then
      insert into public.mail_logs (partner_id, tenant_id, delivery_id, member_id, kind, to_address, status, error)
      values (r.partner_id, r.tenant_id, r.delivery_id, r.member_id, 'auto_reminder', r.email, 'skipped_quota',
              '1日の送信上限に達したため送信しませんでした');
      continue;
    end if;
    i := i + 1;
    token_hash := p_token_hashes[i];
    partner_id := r.partner_id;
    tenant_id := r.tenant_id;
    delivery_id := r.delivery_id;
    member_id := r.member_id;
    to_address := r.email;
    member_name := r.name;
    tenant_name := r.display_name;
    title := r.title;
    due_on := r.due_on;
    expires_at := app.learner_link_expiry(r.delivery_id);
    insert into public.learner_link_tokens (partner_id, tenant_id, member_id, delivery_id, token_hash, expires_at)
    values (r.partner_id, r.tenant_id, r.member_id, r.delivery_id, token_hash, expires_at);
    update public.enrollments en set last_reminded_at = now()
     where en.delivery_id = r.delivery_id and en.member_id = r.member_id;
    return next;
  end loop;
end
$$;
--> statement-breakpoint

-- 自動リマインドの送信結果を記録する。直前（15分以内）に prepare_auto_reminders で発行した
-- リンクの行だけを受け付ける（関係のない行を書かせない）
create function app.record_auto_reminder_results(p_rows jsonb) returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select x.* from jsonb_to_recordset(p_rows)
      as x(token_hash text, status text, provider_id text, error text)
  loop
    insert into public.mail_logs (partner_id, tenant_id, delivery_id, member_id, kind, to_address, provider_id, status, error)
    select l.partner_id, l.tenant_id, l.delivery_id, l.member_id, 'auto_reminder', m.email, r.provider_id,
           case when r.status = 'sent' then 'sent' else 'failed' end, r.error
      from public.learner_link_tokens l join public.members m on m.id = l.member_id
     where l.token_hash = r.token_hash and l.created_by is null and l.delivery_id is not null
       and l.created_at > now() - interval '15 minutes';
    if found then n := n + 1; end if;
  end loop;
  return n;
end
$$;
--> statement-breakpoint

-- 受講者本人による再発行の依頼（0002 を置き換え）：送信上限を確かめ、送信履歴にも残す
drop function app.issue_learner_links_by_email(text, text[]);
--> statement-breakpoint
create function app.issue_learner_links_by_email(p_email text, p_token_hashes text[], p_limit integer)
returns table (token_hash text, member_name text, tenant_name text, expires_at timestamptz)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r record;
  i integer := 0;
  v_left integer;
begin
  perform app.lock_mail_quota();
  v_left := least(greatest(p_limit - app.mail_sent_today(), 0), coalesce(cardinality(p_token_hashes), 0));
  for r in
    select m.id, m.partner_id, m.tenant_id, m.name, m.email, t.display_name
      from public.members m join public.tenants t on t.id = m.tenant_id
     where lower(m.email) = lower(trim(p_email)) and m.status <> 'inactive' and t.status in ('trial', 'active')
     order by m.created_at
  loop
    continue when exists (
      select 1 from public.learner_link_tokens l
       where l.member_id = r.id and l.created_by is null and l.delivery_id is null
         and l.created_at > now() - interval '2 minutes');
    if i >= v_left then
      insert into public.mail_logs (partner_id, tenant_id, member_id, kind, to_address, status, error)
      values (r.partner_id, r.tenant_id, r.id, 'link_request', r.email, 'skipped_quota',
              '1日の送信上限に達したため送信しませんでした');
      continue;
    end if;
    i := i + 1;
    token_hash := p_token_hashes[i];
    member_name := r.name;
    tenant_name := r.display_name;
    expires_at := now() + interval '14 days';
    insert into public.learner_link_tokens (partner_id, tenant_id, member_id, token_hash, expires_at)
    values (r.partner_id, r.tenant_id, r.id, token_hash, expires_at);
    -- 送信の成否はアプリのログに残す（ここでは送る前に1通として数える）
    insert into public.mail_logs (partner_id, tenant_id, member_id, kind, to_address, status)
    values (r.partner_id, r.tenant_id, r.id, 'link_request', r.email, 'sent');
    return next;
  end loop;
end
$$;
--> statement-breakpoint
revoke execute on function app.mail_sent_today(), app.lock_mail_quota(),
  app.prepare_auto_reminders(integer, text[]), app.record_auto_reminder_results(jsonb),
  app.issue_learner_links_by_email(text, text[], integer) from public;
--> statement-breakpoint
grant execute on function app.mail_sent_today(), app.lock_mail_quota(),
  app.prepare_auto_reminders(integer, text[]), app.record_auto_reminder_results(jsonb),
  app.issue_learner_links_by_email(text, text[], integer) to app_user;
