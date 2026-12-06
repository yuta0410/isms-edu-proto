/**
 * 操作マニュアル（ツールの中で見る操作説明の動画）の公開範囲の確認（DB・R2 に接続しない）：npm run test:manual
 * - 立場ごとに見られる章：運営は全16章、会社の管理者は第6〜16章、受講者は第13〜16章
 * - 公開範囲（MANUAL_VISIBLE_ROLES）：未設定なら運営だけ。設定した立場だけ広がる。知らない値は無視
 * - 見せない章は、URL の ?ch= を書き換えても null（画面は 404）。章の名前の形が違うものも null
 * - 動画は R2 の manual/chNN.mp4 の期限付きの署名URL（1時間）。公開URLではない
 * - 目次（lib/manual/chapters.json）の部と、立場ごとの範囲が合っている
 * - 画面とメニューが、上の判定を使っている
 */
import { readFileSync } from "node:fs";

import { canViewChapter, chapterNo, visibleRoles, MANUAL_ROLES, type ManualRole } from "@/lib/manual/access";
import { MANUAL_CHAPTERS, manualView, showManualFor } from "@/lib/manual/server";

let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};
const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `ch${String(from + i).padStart(2, "0")}`);
const ALL = ids(1, 16);
const EXPECT: Record<ManualRole, string[]> = { oem: ids(1, 16), tenant_admin: ids(6, 16), learner: ids(13, 16) };
const LABEL: Record<ManualRole, string> = { oem: "運営", tenant_admin: "会社の管理者", learner: "受講者" };

// 署名URLの確認用の、架空の R2 の設定（通信はしない。署名は手元の計算だけ）
process.env.R2_BUCKET = "test-bucket";
process.env.R2_ENDPOINT = "https://r2.example.test";
process.env.R2_ACCESS_KEY_ID = "TESTKEY";
process.env.R2_SECRET_ACCESS_KEY = "test-secret";

console.log("\n■ 目次（lib/manual/chapters.json）");
check("16章ある（ch01〜ch16）", MANUAL_CHAPTERS.map((c) => c.id).join() === ALL.join());
check("第1部は第1〜5章、第2部は第6〜12章、第3部は第13〜16章（立場ごとの範囲と合う）",
  MANUAL_CHAPTERS.every((c) => {
    const n = chapterNo(c.id)!;
    return c.part.startsWith(n <= 5 ? "第1部" : n <= 12 ? "第2部" : "第3部");
  }));
check("どの章にも長さと小見出しがある", MANUAL_CHAPTERS.every((c) => c.seconds > 30 && c.sections.length > 0));

console.log("\n■ 全員に公開したとき（MANUAL_VISIBLE_ROLES=oem,tenant_admin,learner）の、立場ごとの章");
const everyone = visibleRoles("oem,tenant_admin,learner");
for (const role of MANUAL_ROLES) {
  const can = ALL.filter((id) => canViewChapter(role, id, everyone));
  const cannot = ALL.filter((id) => !canViewChapter(role, id, everyone));
  check(`${LABEL[role]}：見られる章 ${can[0]}〜${can.at(-1)}（${can.length} 章）`, can.join() === EXPECT[role].join(), can.join(","));
  check(`${LABEL[role]}：見られない章 ${cannot.length} 章`, cannot.length === 16 - EXPECT[role].length, cannot.join(",") || "なし");
}

console.log("\n■ 公開範囲の切り替え");
check("未設定なら運営だけ", visibleRoles(undefined).join() === "oem" && visibleRoles("").join() === "oem");
check("会社の管理者だけ足すと、運営と会社の管理者", visibleRoles("tenant_admin").join() === "oem,tenant_admin");
check("大文字・空白があっても読む", visibleRoles(" Learner , TENANT_ADMIN ").join() === "oem,tenant_admin,learner");
check("知らない値は無視する（all・admin・* で広がらない）", visibleRoles("all,admin,*,partner_owner").join() === "oem");
check("運営を書かなくても運営は見られる", visibleRoles("learner").includes("oem"));

console.log("\n■ 画面に渡す内容（既定：運営だけ）");
delete process.env.MANUAL_VISIBLE_ROLES;
check("メニュー：運営には出す", showManualFor("oem"));
check("メニュー：会社の管理者・受講者には出さない", !showManualFor("tenant_admin") && !showManualFor("learner"));
const oem = manualView("oem", undefined);
check("運営：16章の一覧で、最初は第1章", oem?.chapters.length === 16 && oem.selected.id === "ch01");
check("会社の管理者：ページを開いても null（404）", manualView("tenant_admin", undefined) === null && manualView("tenant_admin", "ch06") === null);
check("受講者：ページを開いても null（404）", manualView("learner", undefined) === null && manualView("learner", "ch13") === null);
check("動画の下のクレジット（VOICEVOX:No.7）", oem?.credit === "VOICEVOX:No.7");

console.log("\n■ 画面に渡す内容（全員に公開）");
process.env.MANUAL_VISIBLE_ROLES = "oem,tenant_admin,learner";
for (const role of MANUAL_ROLES) {
  const v = manualView(role, undefined);
  check(`${LABEL[role]}：一覧は ${EXPECT[role].length} 章で、最初は ${EXPECT[role][0]}`, v?.chapters.map((c) => c.id).join() === EXPECT[role].join() && v.selected.id === EXPECT[role][0]);
  const blocked = ALL.filter((id) => !EXPECT[role].includes(id)).filter((id) => manualView(role, id) !== null);
  check(`${LABEL[role]}：見せない章を ?ch= で直接開くと null（404）`, blocked.length === 0, blocked.join(",") || `${16 - EXPECT[role].length} 章すべて`);
  const allowed = EXPECT[role].filter((id) => manualView(role, id)?.selected.id === id);
  check(`${LABEL[role]}：見せる章は ?ch= で開ける`, allowed.length === EXPECT[role].length, `${allowed.length} 章`);
}
check("形の違う章（ch17・ch1・../x・空）は null", ["ch17", "ch1", "../ch01", "", "CH01"].every((id) => manualView("oem", id) === null));
const v = manualView("tenant_admin", "ch07");
check("動画は R2 の manual/ch07.mp4 の署名URL", !!v?.url && v.url.startsWith("https://r2.example.test/test-bucket/manual/ch07.mp4?") && v.url.includes("X-Amz-Signature="));
check("署名URLの期限は1時間（研修動画と同じ）", !!v?.url && v.url.includes("X-Amz-Expires=3600"));
delete process.env.R2_BUCKET;
check("R2 が設定されていなければ URL は null（画面は「再生できません」）", manualView("oem", "ch01")?.url === null);

console.log("\n■ 画面とメニューのコード");
const adminPage = readFileSync("app/admin/manual/page.tsx", "utf8");
const learnPage = readFileSync("app/learn/manual/page.tsx", "utf8");
const layout = readFileSync("app/admin/layout.tsx", "utf8");
const frame = readFileSync("components/admin/admin-frame.tsx", "utf8");
const learnHome = readFileSync("app/learn/page.tsx", "utf8");
const player = readFileSync("components/manual/manual-player.tsx", "utf8");
check("管理画面のページ：ログインを確かめ、立場（運営／会社の管理者）で判定し、null なら 404", adminPage.includes("requireDalContext()") && adminPage.includes('ctx.isOem ? "oem" : "tenant_admin"') && adminPage.includes("if (!view) notFound()"));
check("受講者のページ：受講者のログインを確かめ、受講者で判定し、null なら 404", learnPage.includes("requireLearner()") && learnPage.includes('manualView("learner"') && learnPage.includes("if (!view) notFound()"));
check("管理画面のメニュー：サーバーの判定で「操作マニュアル」を出す", layout.includes("showManualFor(") && frame.includes('href: "/admin/manual", label: "操作マニュアル"') && frame.includes("showManual ? [...NAV[mode], MANUAL_ITEM]"));
check("受講者のホーム：判定が通るときだけ「操作マニュアル」を出す", learnHome.includes('showManualFor("learner") && ('));
check("プレイヤー：動画の下に「ナレーション：…」と「画面はサンプルデータです」", player.includes("ナレーション：{credit}") && player.includes("画面はサンプルデータです"));

console.log(failures === 0 ? "\nすべて成功" : `\n${failures} 件失敗`);
process.exit(failures === 0 ? 0 : 1);
