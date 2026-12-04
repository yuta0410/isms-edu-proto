/** lib/app-url.ts の確認（npx tsx scripts/check-app-url.ts）。環境ごとに期待どおりの URL になるか */
import { appBaseUrl, trustedOrigins } from "@/lib/app-url";

const cases: [string, Record<string, string>, string][] = [
  ["手元", { BETTER_AUTH_URL: "http://localhost:3000" }, "http://localhost:3000"],
  ["Preview", { VERCEL_ENV: "preview", VERCEL_URL: "app-abc123.vercel.app", VERCEL_BRANCH_URL: "app-git-main-team.vercel.app" }, "https://app-git-main-team.vercel.app"],
  ["本番", { VERCEL_ENV: "production", VERCEL_URL: "app-xyz.vercel.app", VERCEL_PROJECT_PRODUCTION_URL: "isms.example.com" }, "https://isms.example.com"],
  ["明示", { APP_BASE_URL: "https://edu.example.jp/", VERCEL_ENV: "production", VERCEL_URL: "x.vercel.app" }, "https://edu.example.jp"],
  ["何もなし", {}, "http://localhost:3000"],
];
let ok = true;
for (const [name, env, want] of cases) {
  const got = appBaseUrl(env);
  const pass = got === want;
  ok &&= pass;
  console.log(`${pass ? "OK " : "NG "} ${name}: ${got}${pass ? "" : `（期待 ${want}）`}`);
}
console.log("Preview で許可する送信元:", trustedOrigins(cases[1][1]).join(", "));
if (!ok) process.exit(1);
