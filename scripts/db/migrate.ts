/**
 * db/migrations を DATABASE_URL_UNPOOLED（Neon の直接接続）の DB に適用する（適用済みは飛ばす）。
 *
 *   npm run db:migrate
 */
import { join } from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

import { describe, ownerUrl } from "./_env";

async function main() {
  const url = ownerUrl();
  console.log(`migrate → ${describe(url)}`);
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: join(process.cwd(), "db", "migrations") });
    console.log("done");
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
