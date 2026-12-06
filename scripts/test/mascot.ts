/**
 * ファビコンとキャラクター（マスコット）の確認（DB・外部につながない）：npm run test:mascot
 * - ファビコンは Next.js のファイル規約（app/favicon.ico・icon1.png・icon2.png・apple-icon.png）
 * - マスコットの画像は public/mascot/ に13種（768×768・背景透明の PNG）
 * - 画面は共通の部品 components/mascot.tsx だけを使う（next/image・sm/md/lg・既定は alt=""）
 * - 決めた画面に決めたポーズが置かれている。face-angry は使わない
 * - 証跡 PDF・スライドの書き出し・動画・メールには入れない
 * - キャラクターの名前は画面に出さない（名前が未定のため）
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { MASCOT_POSES } from "@/components/mascot";

let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};
const read = (f: string) => readFileSync(f, "utf8");

/** PNG の幅・高さ・色の種類（6 = RGBA で透明あり） */
function png(file: string) {
  const b = readFileSync(file);
  return { ok: b.subarray(1, 4).toString() === "PNG", w: b.readUInt32BE(16), h: b.readUInt32BE(20), colorType: b[25] };
}

console.log("\n■ ファビコン（Next.js のファイル規約）");
const ico = readFileSync("app/favicon.ico");
const icoCount = ico.readUInt16LE(4);
const icoSizes = Array.from({ length: icoCount }, (_, i) => ico[6 + i * 16] || 256);
check("app/favicon.ico は 16・32・48 を含む", [16, 32, 48].every((s) => icoSizes.includes(s)), icoSizes.join("/"));
const i1 = png("app/icon1.png");
const i2 = png("app/icon2.png");
const ap = png("app/apple-icon.png");
check("app/icon1.png は 32×32", i1.ok && i1.w === 32 && i1.h === 32);
check("app/icon2.png は 192×192", i2.ok && i2.w === 192 && i2.h === 192);
check("app/apple-icon.png は 180×180", ap.ok && ap.w === 180 && ap.h === 180);
check("ほかにファビコンを決める所がない（metadata の icons・public の favicon）", !/icons\s*:/.test(read("app/layout.tsx")) && !existsSync("public/favicon.ico"));

console.log("\n■ マスコットの画像（public/mascot/）");
check("ポーズは13種", MASCOT_POSES.length === 13);
const bad = MASCOT_POSES.filter((p) => {
  const f = `public/mascot/${p}.png`;
  if (!existsSync(f)) return true;
  const i = png(f);
  return !(i.ok && i.w === 768 && i.h === 768 && i.colorType === 6);
});
check("どのポーズも 768×768・透明ありの PNG", bad.length === 0, bad.join(",") || "13 枚");

console.log("\n■ 共通の部品（components/mascot.tsx）");
const comp = read("components/mascot.tsx");
check("next/image を使う", comp.includes('import Image from "next/image"') && comp.includes("<Image"));
check("大きさは sm・md・lg の3段階", /const SIZE = \{ sm: \d+, md: \d+, lg: \d+ \}/.test(comp));
check("既定は飾り（alt=\"\"・読み上げない）", comp.includes('alt={label ?? ""}') && comp.includes("aria-hidden"));
check("暗い背景用の縁取りがある", comp.includes("onDark"));
let direct = "";
try {
  direct = execFileSync("git", ["grep", "-l", "/mascot/", "--", "app", "components", "lib"], { encoding: "utf8" });
} catch {
  direct = "";
}
const others = direct.split("\n").filter(Boolean).filter((f) => f !== "components/mascot.tsx");
check("画像のパスを直接書いているのは部品だけ", others.length === 0, others.join(",") || "部品だけ");

console.log("\n■ 置いた画面とポーズ");
const PLACES: [string, string, RegExp][] = [
  ["管理者のログイン画面：welcome", "components/login-form.tsx", /<Mascot pose="welcome"/],
  ["受講者のログイン画面：welcome", "app/learn/login/page.tsx", /mascot="welcome"/],
  ["受講者ホーム：reading", "app/learn/page.tsx", /pose="reading"/],
  ["全教材の修了：face-fun（0件なら face-thinking）", "app/learn/page.tsx", /done\.length > 0 \? "face-fun" : "face-thinking"/],
  ["受講の開始（スライドの1枚目）：motivated", "components/learn/course-player.tsx", /current === 0 && <Mascot pose="motivated"/],
  ["受講の開始（動画）：motivated", "components/learn/video-lesson.tsx", /<Mascot pose="motivated"/],
  ["確認テストの開始：quiz-start", "components/learn/course-player.tsx", /<Mascot pose="quiz-start"/],
  ["1問ごとの答え合わせ：correct / incorrect", "components/learn/course-player.tsx", /fb\.correct \? "correct" : "incorrect"/],
  ["合格：face-joy", "components/learn/course-player.tsx", /<Mascot pose="face-joy"/],
  ["不合格：face-sad（もう一度挑戦と一緒）", "components/learn/course-player.tsx", /<Mascot pose="face-sad"[\s\S]*もう一度挑戦/],
  ["AI で教材を作っている間：face-thinking", "app/admin/generate/page.tsx", /<Mascot pose="face-thinking"/],
  ["動画の書き出し中：face-thinking", "components/admin/render-panel.tsx", /active && <Mascot pose="face-thinking"/],
  ["データ0件の表示：face-thinking", "components/empty-state.tsx", /<Mascot pose="face-thinking"/],
  ["404：face-surprised", "app/not-found.tsx", /mascot="face-surprised"/],
  ["受講者の教材の404：face-surprised", "app/learn/not-found.tsx", /mascot="face-surprised"/],
  ["エラー画面：face-surprised", "app/error.tsx", /mascot="face-surprised"/],
];
for (const [label, file, re] of PLACES) check(label, re.test(read(file)));
const EMPTY_USERS = ["app/admin/opportunities/page.tsx", "components/admin/evidence-view.tsx", "components/admin/tenants-view.tsx", "components/dashboard/oem-dashboard.tsx", "components/dashboard/shared.tsx", "components/admin/usage-view.tsx"];
check("データ0件の表示を使う画面（提案・証跡・契約企業・ダッシュボード・配信・API 使用量）", EMPTY_USERS.every((f) => read(f).includes("<EmptyState")));
let angry = "";
try {
  angry = execFileSync("git", ["grep", "-l", "face-angry", "--", "app", "components"], { encoding: "utf8" });
} catch {
  angry = "";
}
check("face-angry は画面で使わない（画像を置くだけ）", angry.split("\n").filter(Boolean).every((f) => f === "components/mascot.tsx"));

console.log("\n■ 入れない所");
const NO = ["lib/export", "lib/email", "video", "app/print", "app/api"];
let hits = "";
try {
  hits = execFileSync("git", ["grep", "-l", "-E", "Mascot|/mascot/", "--", ...NO], { encoding: "utf8" });
} catch {
  hits = "";
}
check("証跡 PDF・メール・動画・印刷用のスライド・API には入れない", hits.trim() === "", hits.trim() || "0 件");

console.log(failures === 0 ? "\nすべて成功" : `\n${failures} 件失敗`);
process.exit(failures === 0 ? 0 : 1);
