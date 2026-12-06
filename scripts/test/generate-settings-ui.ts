/**
 * 「教材をつくる」「教材スタジオ」の設定の画面の表示の確認（DB・Claude API を使わない）：npm run test:generate-options の後半
 * - 会社の管理者・OEM のどちらにも、作るもの（スライド／動画／スライドと動画）・長さ・問題数・対象が出る
 * - 既定（スライド・標準・8問・全社員向け）が選ばれている
 * - 見込み（API の料金・動画の書き出し時間）が出る。単価がない・読み込み中でも落ちない
 * - 標準教材への差し込みでは、長さ・問題数・対象と見込みを出さない
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { GenerateSettings, type OutputKind } from "@/components/admin/generate-settings";
import { DEFAULT_GENERATE_OPTIONS, type EstimateBasis, type GenerateOptions } from "@/lib/generate-options";

let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};
const basis: EstimateBasis = { price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5 }, usdJpy: 150, renderUsdPerHour: 0.63 };
const html = (p: { isOem: boolean; output?: OutputKind; options?: GenerateOptions; basis?: EstimateBasis | null; showDeckSettings?: boolean }) =>
  renderToStaticMarkup(
    createElement(GenerateSettings, {
      isOem: p.isOem,
      output: p.output ?? "slides",
      onOutputChange: () => {},
      options: p.options ?? DEFAULT_GENERATE_OPTIONS,
      onOptionsChange: () => {},
      showDeckSettings: p.showDeckSettings ?? true,
      basis: p.basis === undefined ? basis : p.basis,
    }),
  );
/** そのラジオボタンが選ばれているか（属性の並びに頼らない） */
const checked = (h: string, name: string, value: string) =>
  (h.match(/<input [^>]*>/g) ?? []).some((t) => t.includes(`name="${name}"`) && t.includes(`value="${value}"`) && t.includes('checked=""'));
const count = (h: string, name: string) => (h.match(new RegExp(`name="${name}"`, "g")) ?? []).length;

console.log("\n■ 会社の管理者・OEM の画面");
for (const isOem of [false, true]) {
  const who = isOem ? "OEM（教材スタジオ）" : "会社の管理者";
  const h = html({ isOem });
  check(`${who}：作るもの（スライド／動画／スライドと動画）が出る`, count(h, "output") === 3 && h.includes("スライドと動画"));
  check(`${who}：長さ（短め 5〜6枚／標準 10〜12枚／長め 15〜18枚）`, count(h, "length") === 3 && h.includes("短め（5〜6枚）") && h.includes("標準（10〜12枚）") && h.includes("長め（15〜18枚）"));
  check(`${who}：問題数（5問／8問／10問）`, count(h, "quiz-count") === 3 && ["5問", "8問", "10問"].every((x) => h.includes(x)));
  check(`${who}：対象（全社員向け／新入社員向け／管理職向け）`, count(h, "audience") === 3 && ["全社員向け", "新入社員向け", "管理職向け"].every((x) => h.includes(x)));
  check(`${who}：既定はスライド・標準・8問・全社員向け`, checked(h, "output", "slides") && checked(h, "length", "standard") && checked(h, "quiz-count", "8") && checked(h, "audience", "all"));
  check(`${who}：見込みに API の料金（円・ドル）と書き出し時間が出る`, h.includes('data-testid="generate-estimate"') && /AI の生成（Claude API）：約 [\d.]+〜[\d.]+ 円/.test(h) && h.includes("ドル") && /動画の書き出し（動画にする場合）：約 \d+〜\d+ 分/.test(h));
}
check("OEM の説明は「各社に提供したときに書き出し・全社共通の動画」", html({ isOem: true }).includes("「各社に提供」したときに書き出し、全社共通の動画"));
check("会社の管理者の説明は「承認したあとに書き出し」", html({ isOem: false }).includes("承認したあとに書き出します"));

console.log("\n■ 選んだ値と見込み");
const longH = html({ isOem: false, output: "both", options: { length: "long", quizCount: 10, audience: "manager" } });
check("選んだ値が選ばれた状態で出る（長め・10問・管理職向け・スライドと動画）", checked(longH, "length", "long") && checked(longH, "quiz-count", "10") && checked(longH, "audience", "manager") && checked(longH, "output", "both"));
check("見込みの見出しに枚数と問題数（15〜18枚・10問）", longH.includes("見込み（15〜18枚・10問）"));
check("動画を選んだときは「（動画にする場合）」を付けない", longH.includes("動画の書き出し：約") && !longH.includes("（動画にする場合）"));
const yen = (h: string) => Number(/AI の生成（Claude API）：約 ([\d.]+)〜/.exec(h)?.[1]);
check("長めの方が標準より料金の見込みが高い", yen(longH) > yen(html({ isOem: false })), `${yen(html({ isOem: false }))} 円 → ${yen(longH)} 円`);
check("単価がないときは「計算できません」（落ちない）", html({ isOem: false, basis: { ...basis, price: null } }).includes("計算できません"));
check("読み込み中は「計算しています」", html({ isOem: false, basis: null }).includes("見込みを計算しています"));

console.log("\n■ 標準教材への差し込み");
const base = html({ isOem: false, showDeckSettings: false });
check("長さ・問題数・対象と見込みを出さない（作るものだけ）", count(base, "output") === 3 && count(base, "length") === 0 && !base.includes("generate-estimate"));

console.log(failures === 0 ? "\nすべて成功しました" : `\n${failures} 件失敗しました`);
process.exit(failures === 0 ? 0 : 1);
