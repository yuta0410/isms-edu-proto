-- T15：証跡 PDF の発行記録の保護と、検証ページ（ログイン不要）用の照会。
-- 発行記録（evidence_reports）は追記専用：消せない。書き換えは「PDF のハッシュ値を1回だけ書き込む」ときだけ。
create function app.evidence_reports_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'evidence_reports is append-only (DELETE is not allowed)' using errcode = 'insufficient_privilege';
  end if;
  if old.pdf_sha256 is null and new.pdf_sha256 is not null
     and (new.id, new.partner_id, new.tenant_id, new.report_no, new.title, new.filters, new.snapshot, new.snapshot_sha256,
          new.pdf_storage_path, new.verify_token, new.issued_by, new.issued_at)
         is not distinct from
         (old.id, old.partner_id, old.tenant_id, old.report_no, old.title, old.filters, old.snapshot, old.snapshot_sha256,
          old.pdf_storage_path, old.verify_token, old.issued_by, old.issued_at) then
    return new;
  end if;
  raise exception 'evidence_reports: only the PDF hash can be written once' using errcode = 'insufficient_privilege';
end
$$;
--> statement-breakpoint
create trigger evidence_reports_guard before update or delete on public.evidence_reports
  for each row execute function app.evidence_reports_guard();
--> statement-breakpoint

-- 検証ページ用：検証用の文字列（推測できない64桁）から、照合に必要な最小限の情報だけを返す。
-- 受講者の氏名などの個人情報は返さない。PDF のハッシュ値がまだ書かれていない発行記録は返さない
create function app.verify_evidence(p_token text)
returns table (report_no text, title text, company text, issued_at timestamptz, pdf_sha256 text,
               period_label text, target_count integer, completed_count integer)
language sql stable security definer set search_path = ''
as $$
  select e.report_no, e.title, t.display_name, e.issued_at, e.pdf_sha256,
         e.snapshot ->> 'period_label',
         nullif(e.snapshot #>> '{summary,targets}', '')::integer,
         nullif(e.snapshot #>> '{summary,completed}', '')::integer
    from public.evidence_reports e join public.tenants t on t.id = e.tenant_id
   where p_token ~ '^[0-9a-f]{64}$' and e.verify_token = p_token and e.pdf_sha256 is not null
$$;
--> statement-breakpoint
revoke execute on function app.verify_evidence(text) from public;
--> statement-breakpoint
grant execute on function app.verify_evidence(text) to app_user;
