/**
 * アプリ用の接続文字列を作る（方式A）。
 *
 * Vercel の Neon 連携が入れる DATABASE_URL（プール接続）は所有者ロール（BYPASSRLS あり）なので、
 * 接続先（ホスト・DB名・オプション）だけを使い、ユーザーを app_user、パスワードを
 * APP_DB_PASSWORD に差し替える。こうすると Neon 連携の設定には手を加えずに済む。
 */
import { withExplicitSslMode } from "./ssl";

export const APP_DB_ROLE = "app_user";

export function appDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.DATABASE_URL;
  const password = env.APP_DB_PASSWORD;
  if (!base) throw new Error("DATABASE_URL が未設定です");
  if (!password) throw new Error("APP_DB_PASSWORD が未設定です");
  const u = new URL(base);
  u.username = APP_DB_ROLE;
  u.password = password;
  return withExplicitSslMode(u.toString());
}
