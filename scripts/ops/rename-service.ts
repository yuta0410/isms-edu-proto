/**
 * サービス名の変更（ISMS教育ツール → 情報セキュリティ教育ツール）に合わせて、DB に保存した表示名を直す（運営の手順）。
 *
 *   npm run ops:rename-service            … 直す行と、直した後の値を表示するだけ（何も変えない）
 *   npm run ops:rename-service -- --execute … 1つのトランザクションで直す
 *
 * 直すもの：partners.brand_name（管理画面の左上・ログイン画面に出るパートナーの表示名）
 *   - 「ISMS教育ツール」などの旧名 → lib/brand.json のサービス名
 *   - デモ用パートナーの「E&N ISMSアカデミー」 → 「E&N 情報セキュリティアカデミー」
 * 直さないもの：教材・規定・証跡など、各社の記録として保存した中身（追記のみの記録は書き換えない）
 * 接続先は DATABASE_URL_OWNER（なければ .env.development.local・.env.local）。本番に使うときは、本番の接続文字列を環境変数で渡す。
 * もう一度実行しても、直す行がなければ何もしない。
 */
import { SERVICE_NAME } from "@/lib/brand";

import { connectOwner, readArgs } from "./_ops";

/** 旧名 → 新しい名前（完全一致だけ直す。パートナーが自分で付けた名前は変えない） */
export const RENAMES: Record<string, string> = {
  ISMS教育ツール: SERVICE_NAME,
  "ISMS 教育ツール": SERVICE_NAME,
  ISMS教育資料管理ツール: SERVICE_NAME,
  "ISMS 教育資料管理ツール": SERVICE_NAME,
  "E&N ISMSアカデミー": "E&N 情報セキュリティアカデミー",
};

async function main() {
  const execute = readArgs().execute === true;
  const db = await connectOwner();
  try {
    await db.query("begin");
    const { rows } = await db.query<{ slug: string; brand_name: string }>(
      "select slug, brand_name from public.partners where brand_name = any($1::text[]) order by slug for update",
      [Object.keys(RENAMES)],
    );
    if (rows.length === 0) console.log("直す行はありません（旧名の表示名はありません）");
    for (const r of rows) console.log(`  partners ${r.slug}：「${r.brand_name}」 → 「${RENAMES[r.brand_name]}」`);
    if (execute && rows.length > 0) {
      for (const r of rows) {
        await db.query("update public.partners set brand_name = $2 where slug = $1 and brand_name = $3", [r.slug, RENAMES[r.brand_name], r.brand_name]);
      }
      const { rows: left } = await db.query("select count(*)::int n from public.partners where brand_name = any($1::text[])", [Object.keys(RENAMES)]);
      if (left[0].n !== 0) throw new Error("直した後に旧名が残っています。取り消しました");
      await db.query("commit");
      console.log(`${rows.length} 行を直しました`);
    } else {
      await db.query("rollback");
      if (rows.length > 0) console.log("確認だけです。直すときは --execute を付けてください");
    }
  } catch (e) {
    await db.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
