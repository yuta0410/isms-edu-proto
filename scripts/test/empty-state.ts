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
 * 動画教材（V06〜V08）：
 *   - 動画が0本のとき：上の2人の管理画面（教材ライブラリ・配信）が開き、「動画あり」が出ない
 *   - 確認専用の会社 test-video（パートナー test-empty-co）に、受講者1人と配信3つを用意して受講画面を開く。
 *     動画のない教材（スライド）／動画で配信した後に動画が消えた教材（スライドに戻る）／動画のある教材（動画とクレジット）。
 *     受講者のログインは、DB の関数で受講リンクを発行・使用して Cookie を作る（メールは送らない）。
 *     動画のファイルは R2 に置かない（画面が開くことだけを確かめる。再生の確認は手で行う）
 * 本番の DB（is_demo = false のパートナーがある DB）では動かない。
 */
import { randomBytes, randomUUID } from "node:crypto";

import type { Client } from "pg";

import { OPPORTUNITIES, TENANT_ACCOUNTS } from "../../constants/accounts";
import { PARTNER, TENANT_DIRECTORY } from "../../constants/tenants";
import { hashToken, LEARNER_COOKIE, newToken } from "../../lib/learner/tokens";
import { findBlockedNames } from "../../lib/phishing/content";
import { canSeeManual, canViewChapter, visibleRoles, type ManualRole } from "../../lib/manual/access";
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
  // 標的型メール訓練（会社は訓練の一覧、OEM は会社ごとの集計）
  "/admin/phishing",
  "/admin/phishing/new",
  // 任意の期間で「運営」の内訳を開く（0件）
  "/admin/usage?period=custom&from=2026-01-01&to=2026-01-31&tenant=ops",
];

// Next.js がサーバー側の描画で例外を出したときの画面の印
// app/error.tsx（独自のエラー画面）は data-testid="error-page" を出す
const ERROR_MARKS = ['id="__next_error__"', "This page couldn", "Application error", "Internal Server Error", 'data-testid="error-page"'];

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
  /** 操作マニュアルの立場（指定したアカウントだけ確かめる） */
  manualRole?: ManualRole;
  /** ほかの CSV（動画の視聴の記録など）の期待する応答と、含むべき文言 */
  moreCsv?: { path: string; status: number; has?: string[] }[];
};

/** 受講画面の確認（test-video の受講者） */
/**
 * 操作マニュアル（/admin/manual・/learn/manual）：章を ?ch= で1つずつ開き、見せる章は 200、見せない章は 404 になるか。
 * 期待はアプリと同じ環境変数 MANUAL_VISIBLE_ROLES で決める（未設定なら運営だけ。アプリとこのテストで同じ値にして実行する）
 */
async function checkManual(cookie: string, role: ManualRole, base: string) {
  const visible = visibleRoles(process.env.MANUAL_VISIBLE_ROLES);
  const open = async (path: string) => {
    const res = await fetch(`${BASE}${path}`, { headers: { cookie }, redirect: "manual" });
    return { status: res.status, html: await res.text() };
  };
  const want = canSeeManual(role, visible) ? 200 : 404;
  // メニュー（管理画面のサイドバー・受講者のホームの見出し）に「操作マニュアル」が出るのは、見られるときだけ
  const home = await open(base.startsWith("/learn") ? "/learn" : "/admin/dashboard");
  const link = home.html.includes(base.startsWith("/learn") ? 'data-testid="learner-manual"' : 'data-testid="nav-manual"');
  if (link !== (want === 200)) ng(`メニューの「操作マニュアル」：${link ? "出ている" : "出ていない"}（期待：${want === 200 ? "出す" : "出さない"}）`);
  else ok(`メニューの「操作マニュアル」：${link ? "出ている" : "出ていない"}`);
  const top = await open(base);
  if (top.status !== want) ng(`${base}：${top.status}（期待 ${want}）`);
  else if (want === 200 && !(visibleText(top.html).includes("画面はサンプルデータです") && top.html.includes("ナレーション："))) ng(`${base}：動画の下の表示がない`);
  else ok(`${base}：${want}（${want === 200 ? "目次とプレイヤー・クレジット" : "見せない"}）`);
  const allowed: string[] = [];
  const denied: string[] = [];
  const wrong: string[] = [];
  // 第17章（標的型メール訓練）まで。ch18 は無い章として 404 になる
  for (let n = 1; n <= 18; n++) {
    const id = `ch${String(n).padStart(2, "0")}`;
    const expect = n <= 17 && canViewChapter(role, id, visible) ? 200 : 404;
    const r = await open(`${base}?ch=${id}`);
    if (r.status !== expect) wrong.push(`${id}=${r.status}（期待 ${expect}）`);
    else (expect === 200 ? allowed : denied).push(id);
  }
  if (wrong.length) ng(`${base}?ch=：${wrong.join("、")}`);
  else ok(`${base}?ch=：見られる ${allowed.length} 章（${allowed[0] ?? "なし"}〜${allowed.at(-1) ?? ""}）・直接開いても 404 の章 ${denied.length}`);
}

type LearnerCheck = { cookie: string; adminLabel: string; pages: { path: string; label: string; has: string[]; not: string[] }[] };

const VIDEO_CHAPTERS = JSON.stringify([
  { index: 0, title: "はじめに", start: 0, end: 30 },
  { index: 1, title: "まとめ", start: 30, end: 60 },
]);

/**
 * 確認専用の会社 test-video に、動画の受講画面を確かめる配信を用意する（何度実行してもよい）。
 * 承認済みの標準教材が3つ未満なら null（確認を飛ばす）
 */
async function prepareVideo(db: Client, coPartner: string): Promise<{ learner: LearnerCheck; admin: Account } | null> {
  const { rows: std } = await db.query<{ slug: string; version_id: string; first_slide: string }>(
    `select c.slug, c.current_version_id as version_id,
            (select s.title from public.slides s where s.course_version_id = c.current_version_id order by s.position limit 1) as first_slide
       from public.courses c
      where c.scope = 'standard' and c.current_version_id is not null and c.archived_at is null
      order by c.slug limit 3`,
  );
  if (std.length < 3) return null;
  const [plain, removed, withVideo] = std;
  const { rows: t } = await db.query<{ id: string }>(
    `insert into public.tenants (partner_id, slug, display_name, plan_code, status, contract_started_on)
     values ($1, 'test-video', '【確認用】動画の受講の会社', 'monitor', 'trial', current_date)
     on conflict (partner_id, slug) do update set display_name = excluded.display_name returning id`,
    [coPartner],
  );
  const tenantId = t[0].id;
  const adminUser = await ensureUser(db, "video-admin@example.test", "動画の確認の管理者");
  const password = randomBytes(18).toString("base64url");
  await setPassword(db, adminUser.id, password);
  await upsertMembership(db, adminUser.id, { partnerId: coPartner, tenantId }, "tenant_admin");

  let { rows: m } = await db.query<{ id: string }>("select id from public.members where tenant_id = $1 order by created_at limit 1", [tenantId]);
  if (!m[0]) {
    ({ rows: m } = await db.query<{ id: string }>(
      "insert into public.members (partner_id, tenant_id, name, status) values ($1, $2, '確認用 受講者', 'active') returning id",
      [coPartner, tenantId],
    ));
  }
  const memberId = m[0].id;

  // 標的型メール訓練の学習ページの確認用：送信済みの訓練を1件（毎回、鍵だけ新しくする。メールは送らない）
  {
    const { rows: mm } = await db.query<{ name: string }>("select name from public.members where id = $1", [memberId]);
    let { rows: pc } = await db.query<{ id: string }>(
      "select id from public.phishing_campaigns where tenant_id = $1 and title = '【確認用】訓練' limit 1",
      [tenantId],
    );
    if (!pc[0]) {
      ({ rows: pc } = await db.query<{ id: string }>(
        `insert into public.phishing_campaigns (partner_id, tenant_id, title, theme, difficulty, sender_kind, sender_name, subject, body, hints, report_guide)
         values ($1, $2, '【確認用】訓練', '社内システムの再ログイン', 'normal', 'internal', '情報システム担当', '【至急】社内ポータルの再ログインのお願い',
                 E'各位\n\n本日中に再ログインをお願いします。\n\n{{訓練リンク}}\n\n情報システム担当', '["期限で急がせている", "いつもと違う手順を求めている"]'::jsonb,
                 '不審なメールは情報システム担当へ') returning id`,
        [coPartner, tenantId],
      ));
      await db.query("update public.phishing_campaigns set status = 'sent', sent_at = now() where id = $1", [pc[0].id]);
    }
    const tok = newToken();
    await db.query(
      `insert into public.phishing_targets (partner_id, tenant_id, campaign_id, member_id, token_hash, to_address, send_status, sent_at)
       values ($1, $2, $3, $4, $5, 'learner@example.test', 'sent', now())
       on conflict (campaign_id, member_id) do update set token_hash = excluded.token_hash`,
      [coPartner, tenantId, pc[0].id, memberId, tok.hash],
    );
    phishingCheck = { raw: tok.raw, memberName: mm[0].name };
  }

  const video = (versionId: string) =>
    db.query(
      `insert into public.course_videos (course_version_id, partner_id, tenant_id, lesson_id, storage_path, sha256, size_bytes, duration_sec, chapters, voice_credit)
       values ($1::uuid, $2::uuid, $3::uuid, 'test-video', 'videos/' || $3::text || '/test/not-uploaded.mp4', repeat('0', 64), 1, 60, $4::jsonb, 'VOICEVOX:No.7')
       on conflict (course_version_id, tenant_id) do nothing`,
      [versionId, coPartner, tenantId, VIDEO_CHAPTERS],
    );
  const delivery = async (versionId: string, title: string, mode: "slides" | "video") => {
    // 標準教材は、配信の前に会社の承認が要る（0021）
    await db.query(
      `insert into public.tenant_course_approvals (partner_id, tenant_id, course_id, course_version_id, approved_by_label, note)
       select $1, $2, v.course_id, v.id, '確認用', '確認用の配信のため' from public.course_versions v join public.courses c on c.id = v.course_id
        where v.id = $3 and c.scope = 'standard'
       on conflict (tenant_id, course_version_id) do nothing`,
      [coPartner, tenantId, versionId],
    );
    const { rows: found } = await db.query<{ id: string }>(
      "select id from public.deliveries where tenant_id = $1 and course_version_id = $2 limit 1",
      [tenantId, versionId],
    );
    const id =
      found[0]?.id ??
      (
        await db.query<{ id: string }>(
          `insert into public.deliveries (partner_id, tenant_id, course_version_id, title, due_on, learning_mode)
           values ($1, $2, $3, $4, current_date + 30, $5) returning id`,
          [coPartner, tenantId, versionId, title, mode],
        )
      ).rows[0].id;
    await db.query("update public.deliveries set status = 'active', due_on = greatest(due_on, current_date) where id = $1", [id]);
    await db.query(
      "insert into public.enrollments (partner_id, tenant_id, delivery_id, member_id) values ($1, $2, $3, $4) on conflict (delivery_id, member_id) do nothing",
      [coPartner, tenantId, id, memberId],
    );
    return id;
  };
  const plainId = await delivery(plain.version_id, `【確認用】動画なし：${plain.slug}`, "slides");
  // 動画で配信した後に、動画の記録が消えた配信（受講画面はスライドに戻る）
  await video(removed.version_id);
  const removedId = await delivery(removed.version_id, `【確認用】動画が消えた：${removed.slug}`, "video");
  await db.query("update public.deliveries set learning_mode = 'video' where id = $1", [removedId]);
  await db.query("delete from public.course_videos where course_version_id = $1 and tenant_id = $2", [removed.version_id, tenantId]);
  await video(withVideo.version_id);
  const videoId = await delivery(withVideo.version_id, `【確認用】動画あり：${withVideo.slug}`, "video");
  await db.query("update public.deliveries set learning_mode = 'video' where id = $1", [videoId]);

  // 受講者としてログイン（管理者の文脈で受講リンクを発行し、そのまま使う。メールは送らない）
  const link = newToken();
  const session = newToken();
  await db.query("select set_config('app.user_id', $1, true), set_config('app.tenant_id', $2, true)", [adminUser.id, tenantId]);
  await db.query("select app.issue_learner_link($1, null, $2)", [memberId, link.hash]);
  await db.query("select set_config('app.user_id', '', true), set_config('app.tenant_id', '', true)");
  const { rows: redeemed } = await db.query("select * from app.redeem_learner_link($1, $2)", [link.hash, session.hash]);
  if (!redeemed[0]) throw new Error("確認用の受講者でログインできませんでした");
  if (hashToken(session.raw) !== session.hash) throw new Error("unreachable");

  const VIDEO_UI = "確認テストへ";
  return {
    learner: {
      cookie: `${LEARNER_COOKIE}=${session.raw}`,
      adminLabel: "動画の確認の会社の管理者",
      pages: [
        { path: "/learn", label: "受講する教材の一覧", has: ["動画なし", "動画が消えた", "動画あり"], not: [] },
        { path: `/learn/courses/${plainId}`, label: "動画のない教材（スライドで受講）", has: [plain.first_slide], not: [VIDEO_UI] },
        { path: `/learn/courses/${removedId}`, label: "動画が消えた動画の配信（スライドに戻る）", has: [removed.first_slide], not: [VIDEO_UI, "VOICEVOX"] },
        {
          path: `/learn/courses/${videoId}`,
          label: "動画のある配信（動画とクレジット・出典）",
          // 標準教材の版には公開資料の出典がある：動画の下に、スライドと同じ書き方とリンクで出る
          has: [VIDEO_UI, "ナレーション", "VOICEVOX:No.7", "<video", 'data-testid="video-sources"', "を基に作成", 'target="_blank"'],
          not: [],
        },
      ],
    },
    admin: {
      label: "動画の確認の会社の管理者",
      email: "video-admin@example.test",
      password,
      expect: ["【確認用】動画の受講の会社"],
      partner: [],
      pages: {
        "/admin/courses": { has: ["動画あり"] },
        "/admin/distribution": { has: ["受講形式：動画", "動画がないため、スライドで受講します", "視聴の記録"] },
      },
      csv: 403,
      // まだだれも見ていない動画の配信：見出しと受講者の行（再生0）が出る
      moreCsv: [{ path: `/api/video-watch/csv?delivery=${videoId}`, status: 200, has: ["早送りしようとした回数", "未受講"] }],
    },
  };
}

/** 受講画面を開く（受講者の Cookie で） */
/** 標的型メール訓練の学習ページ（ログインなし）の確認。prepareVideo が用意する */
let phishingCheck: { raw: string; memberName: string } | null = null;

async function checkPhishing() {
  if (!phishingCheck) return;
  console.log("\n■ 標的型メール訓練の学習ページ（ログインなし・確認用の会社 test-video）");
  for (const [path, label, must] of [
    [`/c/${phishingCheck.raw}`, "訓練用リンクの先", "訓練メールでした"],
    [`/c/${phishingCheck.raw}/report`, "報告用リンクの先", "報告ありがとうございます"],
  ] as const) {
    const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
    const html = await res.text();
    const text = visibleText(html);
    const inputs = ["<input", "<form", "<textarea", "<select"].filter((t) => html.includes(t));
    // タグ（<meta>・アイコンの apple-touch-icon など）を除いた、画面に出る文字だけで調べる
    const brands = findBlockedNames(text.replace(/<[^>]*>/g, " "));
    if (res.status !== 200) ng(`${label}：${res.status}`);
    else if (!text.includes(must) || !html.includes('data-testid="training-reveal"')) ng(`${label}：種明かしの文言がない`);
    else if (inputs.length) ng(`${label}：入力欄がある（${inputs.join("、")}）`);
    else if (brands.length) ng(`${label}：実在の名前がある（${brands.join("、")}）`);
    else if (text.includes(phishingCheck.memberName)) ng(`${label}：受講者の名前が出ている`);
    else ok(`${label}：種明かし（「${must}」）・入力欄なし・実在の名前なし・受講者の名前なし`);
  }
  const bad = await fetch(`${BASE}/c/${"A".repeat(43)}`, { redirect: "manual" });
  if (bad.status === 404) ok("知らない鍵の訓練用リンク：404");
  else ng(`知らない鍵の訓練用リンク：${bad.status}`);
}

async function checkLearner(l: LearnerCheck) {
  console.log("\n■ 動画の受講画面（確認用の会社 test-video の受講者）");
  for (const p of l.pages) {
    const res = await fetch(`${BASE}${p.path}`, { headers: { cookie: l.cookie }, redirect: "manual" });
    const html = await res.text();
    const mark = ERROR_MARKS.find((m) => html.includes(m));
    if (res.status !== 200 || mark) {
      ng(`${p.label}（${p.path}）：${res.status}${mark ? `（エラーの画面：${mark}）` : ""}`);
      continue;
    }
    const missing = p.has.filter((x) => !html.includes(x));
    const shown = p.not.filter((x) => visibleText(html).includes(x));
    if (missing.length || shown.length)
      ng(`${p.label}：${missing.length ? `出ているべきものがない（${missing.join("、")}）` : ""}${shown.length ? `出てはいけないものが出ている（${shown.join("、")}）` : ""}`);
    else ok(`${p.label}：開いた（${[...p.has.map((x) => x.replace("<", "")), ...p.not.map((x) => `「${x}」なし`)].join("・")}）`);
  }
}

async function prepare(): Promise<{ accounts: Account[]; learner: LearnerCheck | null }> {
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
       values ($1, 'test-empty', '【確認用】データ0件の会社', 'monitor', 'trial', current_date)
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
      checks: Pick<Account, "pages" | "csv" | "moreCsv" | "manualRole">,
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
        // 動画の視聴は企業ごとの集計だけ（0社のとき）
        "/admin/tenants": { has: ["動画の視聴（企業ごとの集計）", "まだ契約企業がありません"] },
      },
      csv: 200,
      manualRole: "oem",
      // OEM は受講者ごとの視聴の記録を書き出せない
      moreCsv: [{ path: `/api/video-watch/csv?delivery=${randomUUID()}`, status: 403 }],
    });
    await add("データ0件の会社の管理者", "empty-admin@example.test", { partnerId: coPartner, tenantId }, "tenant_admin", [
      "【確認用】データ0件の会社",
      "今月の教材の生成：0 / 100 回（残り 100 回）・ご契約のプラン：モニター",
    ], [CO_NAME], {
      pages: {
        "/admin/dashboard": { not: ["料金", "ドル"] },
        "/admin/usage": { not: ["企業ごとの使用量", "見込み（ドル）"] },
        // 配信が0件：視聴の記録のボタンは出ない
        "/admin/distribution": { not: ["視聴の記録"] },
      },
      csv: 403,
      manualRole: "tenant_admin",
      // 見えない（ない）配信の視聴の記録 → 見つからない
      moreCsv: [{ path: `/api/video-watch/csv?delivery=${randomUUID()}`, status: 404 }],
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

    // 動画が0本のとき（上の2人に見える動画がない）：教材ライブラリに「動画あり」が出ない
    const videos = await n(
      "select count(*)::int n from public.course_videos where tenant_id is null or tenant_id = $1",
      [tenantId],
    );
    if (videos === 0) {
      for (const a of accounts) a.pages["/admin/courses"] = { ...(a.pages["/admin/courses"] ?? {}), not: ["動画あり"] };
    } else console.log(`（全社共通の動画が ${videos} 本あるため、「動画が0本のとき」の確認は飛ばします）`);

    const v = await prepareVideo(db, coPartner);
    if (v) accounts.push(v.admin);
    else console.log("（承認済みの標準教材が3つ未満のため、動画の受講画面の確認は飛ばします）");
    // 確認用の会社を担当する OEM：企業のプラン（モニター）と、動画の視聴の企業ごとの集計（受講者個人の名前は出さない）
    await add("確認用の会社を担当するパートナーの管理者", "empty-co-oem@example.test", { partnerId: coPartner, tenantId: null }, "partner_owner", [
      "統括ダッシュボード",
    ], [CO_NAME], {
      pages: {
        "/admin/tenants": {
          has: ["モニター", "教材の生成（AI） 月100回まで", "動画の視聴（企業ごとの集計）", "【確認用】データ0件の会社"],
          not: ["確認用 受講者"],
        },
      },
      csv: 200,
    });
    await db.query("commit");
    return { accounts, learner: v?.learner ?? null };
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
  if (a.manualRole) await checkManual(cookie, a.manualRole, "/admin/manual");
  for (const m of a.moreCsv ?? []) {
    const res = await fetch(`${BASE}${m.path}`, { headers: { cookie }, redirect: "manual" });
    const text = await res.text();
    const name = m.path.split("?")[0];
    const missing = (m.has ?? []).filter((h) => !text.includes(h));
    if (res.status !== m.status) ng(`${name}：${res.status}（期待 ${m.status}）`);
    else if (missing.length) ng(`${name}：「${missing.join("」「")}」がない`);
    else ok(`${name}：${res.status}${m.has?.length ? `（${m.has.join("・")}あり）` : ""}`);
  }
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
    // ファビコン（app/favicon.ico・icon1/2.png・apple-icon.png）とキャラクター（welcome）
    const icons = ["/favicon.ico", "/icon1.png", "/icon2.png", "/apple-icon.png"].filter((h) => html.includes(`href="${h}`));
    const mascot = /src="[^"]*mascot%2Fwelcome\.png|src="\/mascot\/welcome\.png/.test(html) && html.includes('data-testid="mascot-welcome"');
    if (icons.length === 4 && mascot) ok(`${path}（ログイン前）：ファビコン4種とキャラクター（welcome）`);
    else ng(`${path}（ログイン前）：ファビコン ${icons.length}/4・キャラクター ${mascot ? "あり" : "なし"}`);
  }
  // 画像そのものも、ログインせずに読める
  for (const h of ["/favicon.ico", "/icon1.png", "/apple-icon.png", "/mascot/welcome.png"]) {
    const r = await fetch(`${BASE}${h}`);
    if (r.status === 200 && /image\//.test(r.headers.get("content-type") ?? "")) ok(`${h}：200（${r.headers.get("content-type")}）`);
    else ng(`${h}：${r.status}`);
  }
  // 存在しないページは 404 で、キャラクター（face-surprised）を出す
  {
    const r = await fetch(`${BASE}/no-such-page-for-test`);
    const html = await r.text();
    if (r.status === 404 && html.includes('data-testid="mascot-face-surprised"')) ok("存在しないページ：404・キャラクター（face-surprised）");
    else ng(`存在しないページ：${r.status}・キャラクター ${html.includes("mascot-face-surprised") ? "あり" : "なし"}`);
  }
  const { accounts, learner } = await prepare();
  for (const a of accounts) await check(a);
  await checkPhishing();
  if (learner) {
    await checkLearner(learner);
    console.log(`\n■ 操作マニュアル（受講者）`);
    await checkManual(learner.cookie, "learner", "/learn/manual");
  }
  console.log(failures ? `\n失敗 ${failures} 件` : "\nすべて成功");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
