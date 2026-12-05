/**
 * データが0件の状態で、ログイン後の管理画面が落ちないことを確かめる（2026-12-05 の本番の不具合の再発防止）。
 *
 *   1. 開発用 DB を使うアプリを起動しておく（npm run build && npm run start。既定は http://localhost:3000）
 *   2. npm run test:empty
 *
 * 開発用 DB に、デモの会社とは別の確認専用のパートナーを2つ用意する（何度実行してもよい。消さずに使い回す）：
 *   - test-empty-oem：契約企業が0社のパートナーと、その管理者（partner_owner）  … 本番の開始直後の運営と同じ
 *   - test-empty-co ：受講者・配信・教材が0件の会社 test-empty と、その管理者（tenant_admin）
 * どちらもデモ用（is_demo = true）なので、開発用 DB の作り直し（db:rebuild-dev）を妨げない。
 * パスワードは毎回乱数で作り直し、画面にもログにも出さない。メールは送らない（架空のドメイン）。
 *
 * 確かめること（立場ごと）：
 *   - ログインできる。ログイン画面（/）を開き直すと /admin/dashboard へ送られる
 *   - 管理画面のすべてのページが 200 で開き、エラーの画面になっていない
 *   - ダッシュボードが立場に合っている（パートナーの管理者は統括ダッシュボード、会社の管理者は自社のホーム）
 *   - 画面の上部に、DB のパートナーの会社名・表示名が出ている
 *   - API 使用量（/admin/usage）：パートナーの管理者には0件の一覧（運営の行・料金の見込み）と CSV が出る。
 *     会社の管理者には中身を出さず、CSV も断る。会社のホームには今月の生成回数と残りだけ（料金は出さない）
 *   - デモの見本のデータ（constants/ の会社名・パートナー名・担当者名・提案の題名）と「デモ用データ」の印が、
 *     ログイン画面・受講者のログイン画面・管理画面のどこにも出ない（本番と同じく NEXT_PUBLIC_DEMO_MODE なしで
 *     ビルド・起動したアプリで確かめる。デモ環境のアプリには実行しない）
 * 本番の DB（is_demo = false のパートナーがある DB）では動かない。
 */
import { randomBytes } from "node:crypto";

import { OPPORTUNITIES, TENANT_ACCOUNTS } from "../../constants/accounts";
import { PARTNER, TENANT_DIRECTORY } from "../../constants/tenants";
import { connectOwner, ensureUser, setPassword, upsertMembership } from "../ops/_ops";

const BASE = (process.env.TEST_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

const PAGES = [
  "/admin/dashboard",
  "/admin/courses",
  "/admin/distribution",
  "/admin/evidence",
  "/admin/generate",
  "/admin/materials",
  "/admin/members",
  "/admin/opportunities",
  "/admin/schedule",
  "/admin/tenants",
  "/admin/usage",
  // 任意の期間で「運営」の内訳を開く（0件）
  "/admin/usage?period=custom&from=2026-01-01&to=2026-01-31&tenant=ops",
];

// Next.js がサーバー側の描画で例外を出したときの画面の印
const ERROR_MARKS = ['id="__next_error__"', "This page couldn", "Application error", "Internal Server Error"];

// 本番の画面に出てはいけない、デモの見本の文言（constants/ の見本から作る）
const DEMO_TEXTS = [
  PARTNER.name,
  PARTNER.brand_name,
  "E&Nコンサルティング",
  "スマートフロー",
  ...TENANT_DIRECTORY.map((t) => t.name),
  ...TENANT_ACCOUNTS.map((a) => a.admin_name),
  ...OPPORTUNITIES.map((o) => o.title),
  "デモ用データ",
  "デモ用：テストアカウント",
];

/** 画面の文字だけを見る（script・style の中は、組み込まれた部品のコードなので除く） */
const visibleText = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "");

const demoTextsIn = (html: string) => {
  const text = visibleText(html);
  return [...new Set(DEMO_TEXTS.filter((s) => text.includes(s)))];
};

let failures = 0;
const ok = (s: string) => console.log(`  ✔ ${s}`);
const ng = (s: string) => {
  failures++;
  console.log(`  ✘ ${s}`);
};

type Account = {
  label: string;
  email: string;
  password: string;
  expect: string[];
  partner: string[];
  /** ページごとに、出ているべき文言・出てはいけない文言 */
  pages: Record<string, { has?: string[]; not?: string[] }>;
  /** CSV の書き出し（/api/usage/csv）の期待する応答 */
  csv: number;
};

async function prepare(): Promise<Account[]> {
  const db = await connectOwner();
  try {
    const { rows: real } = await db.query<{ n: number }>("select count(*)::int n from public.partners where not is_demo");
    if (real[0].n > 0) throw new Error("本番のパートナーがある DB です。開発用 DB でだけ実行します");
    await db.query("begin");
    const partner = async (slug: string, name: string) =>
      (
        await db.query<{ id: string }>(
          `insert into public.partners (slug, display_name, brand_name, is_demo) values ($1, $2, $2, true)
           on conflict (slug) do update set display_name = excluded.display_name returning id`,
          [slug, name],
        )
      ).rows[0].id;
    const OEM_NAME = "【確認用】契約企業0社のパートナー";
    const CO_NAME = "【確認用】空の会社のパートナー";
    const oemPartner = await partner("test-empty-oem", OEM_NAME);
    const coPartner = await partner("test-empty-co", CO_NAME);
    const { rows: t } = await db.query<{ id: string }>(
      `insert into public.tenants (partner_id, slug, display_name, plan_code, status, contract_started_on)
       values ($1, 'test-empty', '【確認用】データ0件の会社', 'standard', 'trial', current_date)
       on conflict (partner_id, slug) do update set display_name = excluded.display_name returning id`,
      [coPartner],
    );
    const tenantId = t[0].id;

    const accounts: Account[] = [];
    const add = async (
      label: string,
      email: string,
      scope: { partnerId: string; tenantId: string | null },
      role: string,
      expect: string[],
      partnerTexts: string[],
      checks: Pick<Account, "pages" | "csv">,
    ) => {
      const user = await ensureUser(db, email, label);
      const password = randomBytes(18).toString("base64url");
      await setPassword(db, user.id, password);
      await upsertMembership(db, user.id, scope, role);
      accounts.push({ label, email, password, expect, partner: partnerTexts, ...checks });
    };
    await add("契約企業0社のパートナーの管理者", "empty-oem@example.test", { partnerId: oemPartner, tenantId: null }, "partner_owner", [
      "統括ダッシュボード",
      "まだ契約企業がありません",
    ], [OEM_NAME], {
      pages: {
        "/admin/usage": { has: ["API 使用量", "企業ごとの使用量", "運営", "見込み", "今月", "先月", "任意の期間"] },
        "/admin/usage?period=custom&from=2026-01-01&to=2026-01-31&tenant=ops": {
          has: ["2026-01-01 〜 2026-01-31", "運営 の内訳", "この期間の使用はありません"],
        },
      },
      csv: 200,
    });
    await add("データ0件の会社の管理者", "empty-admin@example.test", { partnerId: coPartner, tenantId }, "tenant_admin", [
      "【確認用】データ0件の会社",
      "今月の教材の生成：0 / 100 回（残り 100 回）",
    ], [CO_NAME], {
      pages: {
        "/admin/dashboard": { not: ["料金", "ドル"] },
        "/admin/usage": { not: ["企業ごとの使用量", "見込み（ドル）"] },
      },
      csv: 403,
    });

    // 前提：パートナーに会社がない／会社にデータがない（ほかの確認で増えていたら止める）
    const n = async (q: string, p: unknown[]) => (await db.query<{ n: number }>(q, p)).rows[0].n;
    const tenantsOfOem = await n("select count(*)::int n from public.tenants where partner_id = $1", [oemPartner]);
    const data = await n(
      `select ((select count(*) from public.members where tenant_id = $1) + (select count(*) from public.deliveries where tenant_id = $1)
             + (select count(*) from public.courses where tenant_id = $1) + (select count(*) from public.policies where tenant_id = $1))::int n`,
      [tenantId],
    );
    if (tenantsOfOem !== 0 || data !== 0) throw new Error(`前提が崩れています（会社 ${tenantsOfOem} 件、会社のデータ ${data} 件）`);
    await db.query("commit");
    return accounts;
  } catch (e) {
    await db.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    await db.end();
  }
}

async function signIn(a: Account): Promise<string | null> {
  const res = await fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email: a.email, password: a.password }),
  });
  if (!res.ok) return null;
  const cookies = res.headers.getSetCookie().map((c) => c.split(";")[0]);
  return cookies.length ? cookies.join("; ") : null;
}

async function check(a: Account) {
  console.log(`\n■ ${a.label}`);
  const cookie = await signIn(a);
  if (!cookie) return ng("ログインできない");
  ok("ログインできた");

  const top = await fetch(`${BASE}/`, { headers: { cookie }, redirect: "manual" });
  const to = top.headers.get("location") ?? "";
  if (top.status >= 300 && top.status < 400 && to.endsWith("/admin/dashboard")) ok("ログイン画面を開くと /admin/dashboard へ送られる");
  else ng(`ログイン後の行き先が違う（${top.status} ${to}）`);

  for (const path of PAGES) {
    const res = await fetch(`${BASE}${path}`, { headers: { cookie }, redirect: "manual" });
    const html = await res.text();
    const mark = ERROR_MARKS.find((m) => html.includes(m));
    if (res.status !== 200 || mark) {
      ng(`${path}：${res.status}${mark ? `（エラーの画面：${mark}）` : ""}`);
      continue;
    }
    const demo = demoTextsIn(html);
    if (demo.length) {
      ng(`${path}：デモの見本の文言が出ている（${demo.join("、")}）`);
      continue;
    }
    const rule = a.pages[path];
    if (rule) {
      const text = visibleText(html);
      const missing = (rule.has ?? []).filter((x) => !text.includes(x));
      const shown = (rule.not ?? []).filter((x) => text.includes(x));
      if (missing.length) ng(`${path}：出ているべき文言がない（${missing.join("、")}）`);
      if (shown.length) ng(`${path}：出てはいけない文言が出ている（${shown.join("、")}）`);
      if (!missing.length && !shown.length) ok(`${path}：立場に合った中身（${[...(rule.has ?? []), ...(rule.not ?? []).map((x) => `「${x}」なし`)].join("・")}）`);
    }
    if (path === "/admin/dashboard") {
      const missing = [...a.expect, ...a.partner].filter((s) => !visibleText(html).includes(s));
      if (missing.length) ng(`${path}：立場に合った表示・DB のパートナー名がない（${missing.join("、")}）`);
      else ok(`${path}：開いた（${[...a.expect, ...a.partner].join("・")}）。デモの文言なし`);
    } else ok(`${path}：開いた。デモの文言なし`);
  }

  // API 使用量の CSV（パートナーの管理者だけ。会社の管理者は断られる）
  const csv = await fetch(`${BASE}/api/usage/csv?period=last`, { headers: { cookie }, redirect: "manual" });
  const body = await csv.text();
  if (csv.status !== a.csv) ng(`/api/usage/csv：${csv.status}（期待 ${a.csv}）`);
  else if (a.csv === 200 && !(body.includes("運営") && body.includes("料金の見込み（USD）"))) ng("/api/usage/csv：運営の行・見出しがない");
  else ok(`/api/usage/csv：${csv.status}${a.csv === 200 ? "（見出しと運営の行あり）" : "（断られた）"}`);
}

async function main() {
  console.log(`アプリ：${BASE}`);
  const ping = await fetch(`${BASE}/`).catch(() => null);
  if (!ping) throw new Error(`${BASE} に接続できません。先に npm run build && npm run start で起動してください`);
  // ログイン前の画面（管理者・受講者のログイン画面）
  for (const path of ["/", "/learn/login"]) {
    const html = await (await fetch(`${BASE}${path}`)).text();
    if (html.includes("デモ用：テストアカウント") || html.includes("デモの受講者"))
      throw new Error("デモ環境（NEXT_PUBLIC_DEMO_MODE=true）のアプリです。本番と同じく、デモなしでビルド・起動してから実行してください");
    const demo = demoTextsIn(html);
    if (demo.length) ng(`${path}（ログイン前）：デモの見本の文言が出ている（${demo.join("、")}）`);
    else ok(`${path}（ログイン前）：デモの文言なし`);
  }
  const accounts = await prepare();
  for (const a of accounts) await check(a);
  console.log(failures ? `\n失敗 ${failures} 件` : "\nすべて成功");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
