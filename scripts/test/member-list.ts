/**
 * 受講者管理の「無効にする」と、顧客・アカウント管理の企業名の列の固定の確認（DB・ブラウザを使わない）：npm run test:member-list
 * - 無効にした・有効に戻した行は元の位置に残る（サーバーが無効の人を下に並べても）。新しく追加した人は末尾
 * - 通知の文言「〇〇さんを無効にしました」「〇〇さんを有効に戻しました」
 * - 企業名の列が左に固定され（sticky left-0）、背景が不透明（横に流れた列が透けない）
 * - 画面のコードが、上の部品を使っている（通知は role="status"、無効の行に data-status）
 */
import { readFileSync } from "node:fs";

import { keepOrder, memberActiveNotice } from "@/lib/member-list";
import { STICKY_CELL, STICKY_HEAD } from "@/lib/sticky-column";

let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};

console.log("\n■ 受講者管理の並び");
const first = [
  { id: "a", name: "青木", status: "active" },
  { id: "b", name: "加藤", status: "active" },
  { id: "c", name: "佐藤", status: "active" },
];
const order = first.map((m) => m.id);
// 加藤さんを無効にした後、サーバーは無効の人を下に並べて返す
const afterServer = [first[0], first[2], { ...first[1], status: "inactive" }];
const kept = keepOrder(afterServer, order);
check("無効にした行は元の位置（2行目）に残る", kept.map((m) => m.id).join() === "a,b,c", kept.map((m) => m.id).join());
check("行の中身は新しい状態（無効）", kept[1].status === "inactive");
const added = keepOrder([{ id: "d", name: "伊藤", status: "invited" }, ...afterServer], order);
check("新しく追加した人は末尾", added.map((m) => m.id).join() === "a,b,c,d", added.map((m) => m.id).join());
check("並べ直す（最新の順を渡す）とサーバーの並びになる", keepOrder(afterServer, afterServer.map((m) => m.id)).map((m) => m.id).join() === "a,c,b");

console.log("\n■ 通知の文言");
check("無効にしたとき", memberActiveNotice("加藤 恵", false) === "加藤 恵さんを無効にしました");
check("有効に戻したとき", memberActiveNotice("加藤 恵", true) === "加藤 恵さんを有効に戻しました");

console.log("\n■ 企業名の列の固定");
for (const [label, cls] of [["見出し", STICKY_HEAD], ["行", STICKY_CELL]] as const) {
  check(`${label}：左に固定（sticky left-0）`, cls.includes("sticky") && cls.includes("left-0"));
  check(`${label}：背景が不透明（bg-card）で、ほかの列より前（z-10）`, cls.includes("bg-card") && cls.includes("z-10"));
  check(`${label}：会社名を折り返して幅を抑える`, cls.includes("whitespace-normal") && cls.includes("max-w-"));
}
check("行のホバーの色も不透明（color-mix）", /group-hover:bg-\[color-mix\(/.test(STICKY_CELL) && !/group-hover:bg-muted\//.test(STICKY_CELL));

console.log("\n■ 画面のコード");
const members = readFileSync("components/admin/members-view.tsx", "utf8");
const tenants = readFileSync("components/admin/tenants-view.tsx", "utf8");
check("受講者管理：並びに keepOrder・通知に memberActiveNotice を使う", members.includes("keepOrder(members, order)") && members.includes("memberActiveNotice("));
check("受講者管理：通知は role=\"status\"（読み上げにも届く）", /data-testid="member-notice"[\s\S]{0,400}role="status"/.test(members));
check("受講者管理：ステータスのバッジ（無効）を残す", members.includes("MEMBER_STATUS_META[m.status]") && members.includes("<Badge variant={status.variant}>{status.label}</Badge>"));
check("顧客・アカウント管理：企業名の見出しと行に固定のクラス", tenants.includes("<TableHead className={STICKY_HEAD}>企業名</TableHead>") && tenants.includes("className={STICKY_CELL}") && tenants.includes('className="group"'));

console.log(failures === 0 ? "\nすべて成功" : `\n${failures} 件失敗`);
process.exit(failures === 0 ? 0 : 1);
