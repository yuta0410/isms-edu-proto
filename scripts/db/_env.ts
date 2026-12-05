/**
 * スクリプト共通：接続情報を読み、マイグレーション用（直接接続・所有者ロール）の接続文字列を返す。
 *
 * - .env.development.local … `npx vercel env pull` で取り込む Neon の接続情報（DATABASE_URL / DATABASE_URL_UNPOOLED）
 * - .env.local             … 手元だけの値（APP_DB_PASSWORD など）
 * 先に読んだ値が優先される（process.loadEnvFile は既存の値を上書きしない）。
 */
import { existsSync } from "node:fs";

import { withExplicitSslMode } from "../../lib/db/ssl";

for (const f of [".env.development.local", ".env.local"]) {
  if (existsSync(f)) process.loadEnvFile(f);
}

/**
 * マイグレーション・シード・ロール設定用。Neon の直接接続（プールを通さない）を使う。
 * アプリの接続（lib/db/index.ts）とは別。
 */
export function ownerUrl(): string {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) {
    throw new Error(
      "DATABASE_URL_UNPOOLED が未設定です（npx vercel env pull .env.development.local --environment=development）",
    );
  }
  return withExplicitSslMode(url);
}

/** ログ用：パスワードを伏せた接続先 */
export function describe(url: string): string {
  const u = new URL(url);
  return `${u.username}@${u.host}${u.pathname}`;
}
