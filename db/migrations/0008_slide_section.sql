-- T14：スライドの構成の中での役割（T10 の intro / incident / risk / rule / company_rule / summary）。
-- 改訂や「標準教材＋自社規定の差し込み」で、自社のルールのスライドを入れる位置を決めるのに使う。デモのシードは空
alter table public.slides add column section text
  check (section is null or section in ('intro', 'incident', 'risk', 'rule', 'company_rule', 'summary'));
