/**
 * 契約企業（テナント）を登録する。
 *
 *   npm run ops:tenant:create -- --partner <パートナー> --slug acme --name "株式会社アクメ" [--trial] [--plan standard] [--employees 30] [--industry 製造]
 *
 * --partner は必須（モニター企業は本番のパートナー、営業デモ・確認用の会社はデモ用パートナー demo）。
 * 取り違えを防ぐため、省略したときは登録しない。
 * --trial はモニター（お試し期間）の会社。状態を trial にし、AI 生成の月の上限はプランによらず
 * AI_MONTHLY_LIMIT_TRIAL（既定100回）になる。本契約に移るときは DB で tenants.status を active にする。
 */
import { connectOwner, partnerBySlug, readArgs } from "./_ops";

async function main() {
  const args = readArgs();
  const slug = String(args.slug ?? "");
  const name = String(args.name ?? "");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug) || !name || typeof args.partner !== "string") {
    throw new Error(
      '使い方：npm run ops:tenant:create -- --partner <パートナー> --slug acme --name "株式会社アクメ"（slug は英小文字・数字・ハイフン。モニター企業は本番のパートナー、確認用はデモ用パートナー demo）',
    );
  }
  const plan = String(args.plan ?? "standard");
  if (!["light", "standard", "premium"].includes(plan)) throw new Error("--plan は light / standard / premium");
  const status = args.trial !== undefined ? "trial" : "active";
  const db = await connectOwner();
  try {
    const partner = await partnerBySlug(db, args.partner);
    const partnerId = partner.id;
    console.log(`パートナー：${partner.name}（${args.partner}）${partner.isDemo ? "【デモ用。モニター企業はここに入れない】" : ""}`);
    const { rows } = await db.query<{ id: string }>(
      `insert into public.tenants (partner_id, slug, display_name, industry, plan_code, employee_count, status, contract_started_on)
       values ($1, $2, $3, $4, $5, $6, $7, current_date) returning id`,
      [partnerId, slug, name, args.industry ? String(args.industry) : null, plan, args.employees ? Number(args.employees) : null, status],
    );
    console.log(`登録しました：${name}（${slug}、ID ${rows[0].id}、${status === "trial" ? "モニター（trial）" : "本契約（active）"}）`);
    console.log(`次に管理者を招待：npm run ops:invite -- --partner ${args.partner} --tenant ${slug} --email <アドレス> --name <氏名>`);
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
