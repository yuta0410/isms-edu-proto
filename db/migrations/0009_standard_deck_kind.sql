-- T14 追加：ai_generations の種類に「標準教材の作成」（standard_deck）を足す。
-- 運営が標準教材を作る費用は記録するが、OEM や会社の月の生成回数（kind = 'deck' だけを数える）には含めない。
alter table public.ai_generations drop constraint ai_generations_kind_check;
--> statement-breakpoint
alter table public.ai_generations
  add constraint ai_generations_kind_check
  check (kind in ('deck', 'standard_deck', 'policy_extract', 'policy_transcribe'));
--> statement-breakpoint
-- 標準教材の作成は会社なし（運営の作業）に限る
alter table public.ai_generations
  add constraint ai_generations_standard_deck_scope_check
  check (kind <> 'standard_deck' or tenant_id is null);
--> statement-breakpoint

-- 保護トリガー：種類の変更は、運営（アプリの接続ではない）が「会社なしの教材生成 → 標準教材の作成」に付け替えるときだけ許す
create or replace function app.ai_generations_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'ai_generations is append-only (DELETE is not allowed)' using errcode = 'insufficient_privilege';
  end if;
  if new.kind <> old.kind then
    if current_user <> 'app_user' and old.kind = 'deck' and new.kind = 'standard_deck' and old.tenant_id is null
       and (new.id, new.partner_id, new.tenant_id, new.user_id, new.keyword, new.created_at, new.policy_id,
            new.status, new.model, new.attempts, new.input_tokens, new.output_tokens, new.duration_ms, new.error,
            new.finished_at, new.course_version_id)
           is not distinct from
           (old.id, old.partner_id, old.tenant_id, old.user_id, old.keyword, old.created_at, old.policy_id,
            old.status, old.model, old.attempts, old.input_tokens, old.output_tokens, old.duration_ms, old.error,
            old.finished_at, old.course_version_id) then
      return new;
    end if;
    raise exception 'ai_generations: these columns cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  if new.id <> old.id or new.partner_id <> old.partner_id
     or new.tenant_id is distinct from old.tenant_id or new.user_id <> old.user_id
     or new.keyword <> old.keyword or new.created_at <> old.created_at
     or new.policy_id is distinct from old.policy_id then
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

-- これまでに運営スクリプトで作った標準教材の記録（会社なし・「標準教材：」で始まる）を付け替える
update public.ai_generations
   set kind = 'standard_deck'
 where kind = 'deck' and tenant_id is null and keyword like '標準教材：%';
