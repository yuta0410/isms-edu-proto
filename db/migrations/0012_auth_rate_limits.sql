-- T23：ログインなどの回数制限の記録（Better Auth の rateLimit、storage: "database"）
-- 本番では複数のサーバーが同時に動くため、メモリではなく DB で回数を数える。
-- 1行 = 1つの「接続元の IP アドレス＋画面（API）の組」。持つのは回数と最後の時刻だけ。
-- 古い行は Better Auth が自動で消す（制限の時間を過ぎた行）。
-- auth スキーマはログイン前に使うため RLS の対象外（他の auth の表と同じ）。
create table auth.rate_limits (
  id           uuid primary key default gen_random_uuid(),
  key          text not null unique,
  count        integer not null,
  last_request bigint not null -- ミリ秒（Date.now()）
);
--> statement-breakpoint
create index rate_limits_last_request_idx on auth.rate_limits (last_request);
--> statement-breakpoint
grant select, insert, update, delete on auth.rate_limits to app_user;
