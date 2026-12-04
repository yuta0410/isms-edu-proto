/**
 * テストメールを1通送る（Resend）。宛先は引数で必ず指定する。
 *
 *   npm run mail:test -- you@example.com
 */
import { existsSync } from "node:fs";

import { maskAddress, mailFrom, sendMail } from "@/lib/email/send";
import { testMail } from "@/lib/email/templates";

for (const f of [".env.development.local", ".env.local"]) {
  if (existsSync(f)) process.loadEnvFile(f);
}

async function main() {
  const to = process.argv[2];
  if (!to || !/^[^@\s]+@[^@\s]+$/.test(to)) throw new Error("宛先を指定してください：npm run mail:test -- you@example.com");
  const sentAt = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
  console.log(`送信元：${mailFrom()} → 宛先：${maskAddress(to)}`);
  const { id } = await sendMail(testMail(to, sentAt));
  console.log(id ? `送信しました（Resend のID：${id}）` : "RESEND_API_KEY が未設定のため送信していません");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
