/**
 * db/seed.sql（デモ用パートナー demo のデータ）を DATABASE_URL_UNPOOLED（Neon の直接接続）の DB に投入する。
 * すでに demo パートナーがある DB には投入しない（二重投入の防止）。
 *
 *   npm run db:seed
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Client } from "pg";

import { describe, ownerUrl } from "./_env";

async function main() {
  const url = ownerUrl();
  console.log(`seed → ${describe(url)}`);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rowCount } = await client.query("select 1 from public.partners where slug = 'demo'");
    if (rowCount) throw new Error("demo パートナーは投入済みです。やり直す場合は DB を作り直してください");
    await client.query("begin");
    await client.query(readFileSync(join(process.cwd(), "db", "seed.sql"), "utf8"));
    await client.query("commit");
    console.log("done");
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
