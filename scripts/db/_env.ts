/** スクリプト共通：.env.local を読み、所有者ロールの接続文字列を返す。 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

/** マイグレーション・シード用（表の所有者ロール）。アプリの DATABASE_URL とは別。 */
export function ownerUrl(): string {
  const url = process.env.DATABASE_URL_OWNER;
  if (!url) throw new Error("DATABASE_URL_OWNER が未設定です（.env.local）");
  return url;
}

/** ログ用：パスワードを伏せた接続先 */
export function describe(url: string): string {
  const u = new URL(url);
  return `${u.username}@${u.host}${u.pathname}`;
}
