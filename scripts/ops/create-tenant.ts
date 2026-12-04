/**
 * 契約企業（テナント）を登録する。
 *
 *   npm run ops:tenant:create -- --slug acme --name "株式会社アクメ" [--partner demo] [--plan standard] [--employees 30] [--industry 製造]
 */
import { connectOwner, partnerIdBySlug, readArgs } from "./_ops";

async function main() {
  const args = readArgs();
  const slug = String(args.slug ?? "");
  const name = String(args.name ?? "");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug) || !name) {
    throw new Error('使い方：npm run ops:tenant:create -- --slug acme --name "株式会社アクメ"（slug は英小文字・数字・ハイフン）');
  }
  const plan = String(args.plan ?? "standard");
  if (!["light", "standard", "premium"].includes(plan)) throw new Error("--plan は light / standard / premium");
  const db = await connectOwner();
  try {
    const partnerId = await partnerIdBySlug(db, String(args.partner ?? "demo"));
    const { rows } = await db.query<{ id: string }>(
      `insert into public.tenants (partner_id, slug, display_name, industry, plan_code, employee_count, contract_started_on)
       values ($1, $2, $3, $4, $5, $6, current_date) returning id`,
      [partnerId, slug, name, args.industry ? String(args.industry) : null, plan, args.employees ? Number(args.employees) : null],
    );
    console.log(`登録しました：${name}（${slug}、ID ${rows[0].id}）`);
    console.log(`次に管理者を招待：npm run ops:invite -- --tenant ${slug} --email <アドレス> --name <氏名>`);
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
