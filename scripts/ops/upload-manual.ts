/**
 * 操作マニュアル動画（manual/out/dist の ch01〜ch16.mp4）を Cloudflare R2 の manual/ に置く（運営の手順）。
 * 章を撮り直したら、manual/ で `node run.mjs join` をしてから、同じコマンドで差し替える。
 *
 *   npm run manual:upload -- --bucket <バケット名> [--only ch08,ch09] [--execute]
 *
 *   --bucket   置き先のバケット名。環境変数 R2_BUCKET と同じでなければ止める（別のバケットへの取り違え防止）。
 *              本番は isms-edu-prod
 *   --only     その章だけ置く（カンマ区切り）。省くと全章
 *   --execute  実際に置く。付けないときは、置く内容と大きさを表示するだけ（何も変えない）
 *
 * - 置き場所：manual/chNN.mp4（同じ名前を上書きする。動画は公開URLにせず、アプリが期限付きの署名URLで渡す）
 *   中身のハッシュ値（sha256）を metadata に付け、同じ中身ならアップロードを省く
 * - 目次（manual/out/dist/manifest.json）を lib/manual/chapters.json に書き写す（章名・部・長さ・小見出し）。
 *   長さが変わったときは、この JSON をコミットしてデプロイすると画面の表示も変わる
 * - R2 の接続先は環境変数 R2_BUCKET・R2_ENDPOINT・R2_ACCESS_KEY_ID・R2_SECRET_ACCESS_KEY
 *   （先に設定した値が優先。なければ .env.development.local・.env.local。値は表示しない）
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { manualObjectKey } from "@/lib/manual/access";
import { headObject, putObject, r2Config } from "@/lib/storage/r2";

import { readArgs } from "./_ops";

const DIST = join(process.cwd(), "manual", "out", "dist");
const CHAPTERS_JSON = join(process.cwd(), "lib", "manual", "chapters.json");

type Manifest = {
  credit: string;
  chapters: { id: string; part: string; label: string; title: string; seconds: number; sections: { no: string; title: string; t: number }[] }[];
};

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

async function main() {
  const args = readArgs();
  const bucket = typeof args.bucket === "string" ? args.bucket : "";
  const execute = args.execute === true;
  const only = typeof args.only === "string" ? new Set(args.only.split(",").map((s) => s.trim())) : null;
  if (!bucket) throw new Error("使い方：npm run manual:upload -- --bucket <バケット名> [--only ch08] [--execute]");

  const r2 = r2Config();
  if (!r2) throw new Error("R2 の接続先（R2_BUCKET・R2_ENDPOINT・R2_ACCESS_KEY_ID・R2_SECRET_ACCESS_KEY）が設定されていません");
  if (r2.bucket !== bucket) throw new Error(`置き先のバケットが違います（指定：${bucket}／接続先：${r2.bucket}）。止めました`);

  const manifestFile = join(DIST, "manifest.json");
  if (!existsSync(manifestFile)) throw new Error(`${manifestFile} がありません。manual/ で node run.mjs join をしてください`);
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as Manifest;
  const targets = manifest.chapters.filter((c) => !only || only.has(c.id));
  if (only && targets.length !== only.size) throw new Error(`--only に目次にない章があります：${[...only].join(",")}`);

  console.log(`R2 のバケット：${r2.bucket}（${execute ? "置きます" : "確認だけ。置くときは --execute"}）`);
  let total = 0;
  let sent = 0;
  for (const c of targets) {
    const file = join(DIST, `${c.id}.mp4`);
    if (!existsSync(file)) throw new Error(`${file} がありません`);
    const size = statSync(file).size;
    total += size;
    const key = manualObjectKey(c.id);
    const body = new Uint8Array(readFileSync(file));
    const sha256 = createHash("sha256").update(body).digest("hex");
    const head = await headObject(key);
    const same = head?.metadata.sha256 === sha256 && head.size === size;
    const state = same ? "同じ中身のため省く" : head ? "差し替え" : "新規";
    console.log(`  ${key}  ${mb(size)}  ${c.label} ${c.title}（${Math.round(c.seconds)} 秒）  … ${state}`);
    if (!execute || same) continue;
    await putObject(key, body, { contentType: "video/mp4", metadata: { sha256, chapter: c.id } });
    const after = await headObject(key);
    if (after?.size !== size || after.metadata.sha256 !== sha256) throw new Error(`${key} を置いたあとの確認で一致しませんでした`);
    sent++;
  }
  console.log(`合計 ${targets.length} 本・${mb(total)}${execute ? `（置いた ${sent} 本）` : ""}`);

  // 目次はいつも全章を書き写す（--only のときも）
  const next = `${JSON.stringify(manifest, null, 2)}\n`;
  const prev = existsSync(CHAPTERS_JSON) ? readFileSync(CHAPTERS_JSON, "utf8") : "";
  if (execute && prev !== next) {
    writeFileSync(CHAPTERS_JSON, next);
    console.log("lib/manual/chapters.json を更新しました（コミットしてデプロイすると、画面の章名・長さが変わります）");
  } else if (prev !== next) {
    console.log("lib/manual/chapters.json は --execute のときに更新します");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
