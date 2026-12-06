/**
 * パートナー（OEM 事業者）を登録する。モニター企業は、デモ用パートナー demo ではなく、ここで作る本番のパートナーに入れる。
 *
 *   npm run ops:partner:create -- --slug en --name "E&Nコンサルティング株式会社" --brand "情報セキュリティ教育ツール"
 *
 * 本番のパートナーは is_demo = false で作る（デモ用のパートナーは db/seed.sql だけが作る）。
 * パートナーの担当者は npm run ops:invite -- --partner <slug> --role partner_owner で招待する。
 */
import { connectOwner, readArgs } from "./_ops";

async function main() {
  const args = readArgs();
  const slug = String(args.slug ?? "");
  const name = String(args.name ?? "").trim();
  const brand = String(args.brand ?? "").trim();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug) || !name || !brand) {
    throw new Error('使い方：npm run ops:partner:create -- --slug <英小文字> --name "<会社名>" --brand "<サービスの表示名>"');
  }
  if (slug === "demo") throw new Error("slug「demo」はデモ用パートナーのために使っています。別の slug にしてください");
  const db = await connectOwner();
  try {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.partners (slug, display_name, brand_name, is_demo) values ($1, $2, $3, false) returning id`,
      [slug, name, brand],
    );
    console.log(`登録しました：${name}（${slug}、本番用、ID ${rows[0].id}）`);
    console.log(`次に担当者を招待：npm run ops:invite -- --partner ${slug} --email <アドレス> --name <氏名> --role partner_owner`);
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
