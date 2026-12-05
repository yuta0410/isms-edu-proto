/**
 * 動画の下に出す出典の確認（DB を使わない）：npm run test:video-sources
 * - 出典のある版：公開資料はスライドと同じ書き方・URL はリンク・社内規定も出る・重複は1つに
 * - 出典が多いときは「出典を見る」で折りたたむ
 * - 出典が1つもない版：何も出さない（落ちない）
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { VideoSources } from "@/components/video-sources";
import {
  deckSourceList,
  PUBLIC_SOURCES,
  publicSource,
  sourceLabel,
  splitSourceUrls,
} from "@/lib/sources";
import type { SlideSource } from "@/lib/types";

let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};
const html = (
  sources: { public: string[]; policy: string[] },
  tone?: "dark" | "light",
) => renderToStaticMarkup(createElement(VideoSources, { sources, tone }));

const pub = (i: number) => publicSource(PUBLIC_SOURCES[i].key)!;
const policy: SlideSource = {
  kind: "policy",
  title: "情報セキュリティ基本規程",
  clause: "第12条",
};
const instruction: SlideSource = {
  kind: "instruction",
  title: "管理者の追加指示（自社のルール）",
};

console.log("■ 出典のある版");
const two = deckSourceList([
  { sources: [pub(0), policy] },
  { sources: [pub(0), instruction] },
  { sources: undefined },
]);
check(
  "公開資料1つ（重複は1つに）・社内規定1つ・追加指示は出さない",
  two.public.length === 1 && two.policy.length === 1,
  JSON.stringify(two).slice(0, 80),
);
check(
  "公開資料はスライドと同じ書き方",
  two.public[0] === sourceLabel(pub(0)),
  two.public[0].slice(0, 60),
);
const h2 = html(two, "dark");
const url = splitSourceUrls(two.public[0]).find((p) => p.url)?.url;
check(
  "URL がリンクになっている",
  !!url && h2.includes(`href="${url}"`) && h2.includes('target="_blank"'),
  url ?? "URL なし",
);
check(
  "社内規定の出典が出る",
  h2.includes("社内規定「情報セキュリティ基本規程」 第12条"),
);
check(
  "見出し「出典」と注意書き（3件以下は開いたまま）",
  h2.includes(">出典<") &&
    h2.includes("不正確な場合") &&
    !h2.includes("<details"),
);

console.log("\n■ 出典が多い版");
const many = deckSourceList(
  PUBLIC_SOURCES.slice(0, 5).map((_, i) => ({ sources: [pub(i)] })),
);
const hm = html(many);
check(
  "「出典を見る（5件）」で折りたたむ",
  hm.includes("<details") && hm.includes("出典を見る（5件）"),
);
check(
  "5件ともリンクつきで出る",
  (hm.match(/<li>/g) ?? []).length === 5 &&
    (hm.match(/<a /g) ?? []).length >= 4,
);

console.log("\n■ 出典のない版");
const none = deckSourceList([{ sources: [] }, { sources: [instruction] }, {}]);
check("出典の一覧は空", none.public.length === 0 && none.policy.length === 0);
check(
  "何も出さない（落ちない）",
  html(none) === "" && html({ public: [], policy: [] }, "dark") === "",
);
check("スライドが0枚でも落ちない", html(deckSourceList([])) === "");

console.log(failures ? `\n${failures} 件失敗` : "\nすべて成功");
process.exit(failures ? 1 : 0);
