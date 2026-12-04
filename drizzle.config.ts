import { existsSync } from "node:fs";

import { defineConfig } from "drizzle-kit";

for (const f of [".env.development.local", ".env.local"]) {
  if (existsSync(f)) process.loadEnvFile(f);
}

// マイグレーションは手書き SQL（db/migrations）。drizzle-kit は migrate / studio にだけ使い、
// generate（スキーマからの自動生成）は使わない。詳しくは db/README.md。
export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/db/schema.ts",
  out: "./db/migrations",
  schemaFilter: ["public", "auth"],
  dbCredentials: { url: process.env.DATABASE_URL_UNPOOLED ?? "" },
});
