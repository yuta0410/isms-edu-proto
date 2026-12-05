/**
 * ビルドしたアプリ（next start）を、開発用 DB の設定で起動する（test:empty と画面の確認用）。
 *
 *   NEXT_PUBLIC_DEMO_MODE=false npm run build
 *   npm run start:dev-db [-- --port 3000]
 *
 * next start（production モード）は .env.development.local を読まず .env.production.local（本番の DB の接続先）を
 * 読むため、そのまま起動すると本番の DB につながる。このスクリプトは .env.development.local と .env.local の値を
 * 環境変数として明示して渡す（ファイルより環境変数が優先される）。DB の接続先が .env.production.local と同じなら止める。
 * デモ用の表示は出さない（NEXT_PUBLIC_DEMO_MODE=false。ビルドのときにも同じ値を渡す）。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const read = (f) => (existsSync(f) ? parseEnv(readFileSync(f, "utf8")) : {});
const dev = { ...read(".env.local"), ...read(".env.development.local") }; // 開発用 DB の接続先は .env.development.local を優先
const prod = read(".env.production.local");

const host = (u) => {
  try {
    return new URL(u).hostname.replace(/-pooler\./, ".");
  } catch {
    return null;
  }
};
if (!dev.DATABASE_URL) throw new Error(".env.development.local に DATABASE_URL がありません（npx vercel env pull .env.development.local --environment=development）");
const prodHosts = new Set([prod.DATABASE_URL, prod.DATABASE_URL_UNPOOLED].map(host).filter(Boolean));
if (prodHosts.has(host(dev.DATABASE_URL))) throw new Error("開発用の設定の DB が本番と同じ接続先です。起動しません");

const i = process.argv.indexOf("--port");
const port = i > 0 ? process.argv[i + 1] : "3000";
if (!/^\d{2,5}$/.test(port)) throw new Error("--port は数字で指定してください");
const env = {
  ...process.env,
  ...dev,
  // 本番の値を読ませないよう、本番の設定ファイルにある項目はすべて開発用の値（なければ空）で上書きする
  ...Object.fromEntries(Object.keys(prod).map((k) => [k, dev[k] ?? ""])),
  BETTER_AUTH_URL: `http://localhost:${port}`,
  NEXT_PUBLIC_DEMO_MODE: "false",
};
console.log(`開発用 DB（${host(dev.DATABASE_URL)}）で http://localhost:${port} に起動します`);
const child = spawn(`npx next start -p ${port}`, { env, stdio: "inherit", shell: true });
child.on("exit", (code) => process.exit(code ?? 0));
