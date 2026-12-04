/**
 * アプリ専用ロール app_user にログインとパスワードを設定する（所有者ロールで実行）。
 * パスワードは APP_DB_PASSWORD（.env.local）から読み、リポジトリには残さない。
 *
 *   npm run db:setup-app-role
 *
 * 実行後、アプリの DATABASE_URL は app_user で接続する文字列にする。
 */
import { Client } from "pg";

import { describe, ownerUrl } from "./_env";

async function main() {
  const password = process.env.APP_DB_PASSWORD;
  if (!password || password.length < 24) {
    throw new Error("APP_DB_PASSWORD（24文字以上）を .env.local に設定してください");
  }
  const url = ownerUrl();
  console.log(`setup app_user → ${describe(url)}`);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(
      `alter role app_user with login nobypassrls password ${client.escapeLiteral(password)}`,
    );
    const u = new URL(url);
    u.username = "app_user";
    u.password = "<APP_DB_PASSWORD>";
    console.log("done. DATABASE_URL の例:");
    console.log(`  ${u.toString().replace("%3CAPP_DB_PASSWORD%3E", "<APP_DB_PASSWORD>")}`);
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
