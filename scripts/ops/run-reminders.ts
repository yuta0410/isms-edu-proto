/**
 * 自動リマインドを今すぐ1回動かす（開発中の確認用。本番は定期実行：T24）。
 *
 *   npm run ops:remind                       … 起動中のアプリ（APP_BASE_URL など）に送る
 *   npm run ops:remind -- --url http://localhost:3000
 *
 * CRON_SECRET は .env.local から読む。値は画面に出さない。
 */
import { appBaseUrl, readArgs } from "./_ops";

(async () => {
  const args = readArgs();
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("CRON_SECRET が未設定です（.env.local に16文字以上の乱数を書いてください）");
  const base = (typeof args.url === "string" ? args.url : appBaseUrl()).replace(/\/$/, "");
  const res = await fetch(`${base}/api/cron/reminders`, { method: "POST", headers: { Authorization: `Bearer ${secret}` } });
  const body = await res.json().catch(() => ({}));
  console.log(`呼び出し先：${base}/api/cron/reminders → ${res.status}`, JSON.stringify(body));
  if (!res.ok) process.exit(1);
})().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
