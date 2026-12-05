/**
 * 書き出した動画（video/out/<動画ID>.mp4）を Cloudflare R2 に置き、教材の版に紐づける（V08。運営の手順）。
 *
 *   npm run video:upload -- --lesson <動画ID> --course <教材の slug> [--tenant <会社の slug>] [--partner <パートナー>]
 *                           [--version <版の番号>] [--allow-mismatch] [--execute]
 *
 *   --lesson    video/out の動画ID（例：phishing--smart-flow）。<動画ID>.mp4・.chapters.json が必要。
 *               .render.json（書き出しの時間）と <動画ID>-start.png（表紙）があれば一緒に入れる
 *   --course    紐づける教材の slug（標準教材・監修教材・自社版）
 *   --tenant    会社ごとの動画（その会社の社内規定を反映した動画）にするとき。省くと全社共通の動画
 *   --version   版の番号。省くと承認済みの最新版（courses.current_version_id）
 *   --allow-mismatch  動画のチャプターの題名が版のスライドの題名と合わなくても入れる（確認用。受講者が見る動画と
 *               教材の中身が違ってしまうので、本番では使わない）
 *   --execute   実際に置く。付けないときは、置く内容を表示するだけ（何も変えない）
 *
 * - 保存場所：videos/<会社の ID か shared>/<版の ID>/<sha256>.mp4（同じ名前があれば上書きしない）
 * - 同じ版・同じ会社の動画がすでにあれば、記録を新しい動画に差し替える（古いファイルは R2 に残す。
 *   視聴ログに古い動画のハッシュが残っているため。消すのは会社の削除 ops:tenant:purge のとき）
 * - 本番の DB（.env.production.local の接続先、または本番のパートナー（is_demo = false）がある DB）では動かない
 *   （本番で使う手順は未整備）
 * - 接続先：DB は .env.development.local の DATABASE_URL_UNPOOLED（所有者ロール）、R2 は .env.local の R2_*
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { headObject, putObject, r2Config } from "@/lib/storage/r2";

import { connectOwner, readArgs, tenantBySlug } from "./_ops";
import { ownerUrl } from "../db/_env";

const OUT = join(process.cwd(), "video", "out");
const LESSON = /^[a-z0-9][a-z0-9-]*$/;

/** 本番の DB の接続先（.env.production.local）。読めなければ null */
function productionHosts(): string[] {
  const f = ".env.production.local";
  if (!existsSync(f)) return [];
  const hosts: string[] = [];
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(DATABASE_URL\w*)\s*=\s*"?([^"\s]+)"?/);
    if (!m) continue;
    try {
      hosts.push(new URL(m[2]).hostname.replace(/-pooler\./, "."));
    } catch {
      // 値でない行は飛ばす
    }
  }
  return hosts;
}

type ChaptersFile = { lesson_id: string; title: string; total_seconds: number; chapters: { index: number; title: string; start: number; end: number }[]; voice_credit?: string };

async function main() {
  const args = readArgs();
  const lesson = typeof args.lesson === "string" ? args.lesson : "";
  const courseSlug = typeof args.course === "string" ? args.course : "";
  if (!LESSON.test(lesson) || !courseSlug) {
    throw new Error("使い方：npm run video:upload -- --lesson <動画ID> --course <教材の slug> [--tenant <会社>] [--version <番号>] [--execute]");
  }
  const execute = args.execute === true;

  const dbHost = new URL(ownerUrl()).hostname.replace(/-pooler\./, ".");
  if (productionHosts().includes(dbHost)) throw new Error("本番の DB には入れません（このスクリプトは開発用の DB だけで使う）");
  const r2 = r2Config();
  if (!r2) throw new Error("R2 の設定（R2_BUCKET など）がありません");
  console.log(`R2 のバケット：${r2.bucket}`);

  // --- 書き出した動画のファイル
  const mp4Path = join(OUT, `${lesson}.mp4`);
  const chaptersPath = join(OUT, `${lesson}.chapters.json`);
  if (!existsSync(mp4Path) || !existsSync(chaptersPath)) throw new Error(`video/out に ${lesson}.mp4 と ${lesson}.chapters.json が必要です`);
  const mp4 = new Uint8Array(readFileSync(mp4Path));
  const sha256 = createHash("sha256").update(mp4).digest("hex");
  const meta = JSON.parse(readFileSync(chaptersPath, "utf8")) as ChaptersFile;
  if (meta.lesson_id !== lesson || !Array.isArray(meta.chapters) || meta.chapters.length === 0) throw new Error("chapters.json の中身が正しくありません");
  const renderPath = join(OUT, `${lesson}.render.json`);
  const render = existsSync(renderPath) ? (JSON.parse(readFileSync(renderPath, "utf8")) as { render_seconds?: number; rendered_at?: string }) : null;
  const posterFile = join(OUT, `${lesson}-start.png`);
  const poster = existsSync(posterFile) ? new Uint8Array(readFileSync(posterFile)) : null;

  const db = await connectOwner();
  try {
    const { rows: real } = await db.query<{ n: number }>("select count(*)::int n from public.partners where not is_demo");
    if (real[0].n > 0) throw new Error("本番のパートナーがある DB です。開発用 DB でだけ使います");
    // --- 紐づける版（会社を指定したら、その会社の自社版を優先。なければ標準・監修教材）
    const tenant = typeof args.tenant === "string" ? await tenantBySlug(db, args.tenant, typeof args.partner === "string" ? args.partner : undefined) : null;
    const { rows: courses } = await db.query<{ id: string; title: string; scope: string; current_version_id: string | null }>(
      `select c.id, c.title, c.scope, c.current_version_id from public.courses c
        where c.slug = $1 and c.archived_at is null
          and (c.tenant_id is null or c.tenant_id = $2)
          and ($2::uuid is null or c.partner_id is null or c.partner_id = (select partner_id from public.tenants where id = $2))
        order by c.tenant_id nulls last, c.partner_id nulls last limit 1`,
      [courseSlug, tenant?.id ?? null],
    );
    const course = courses[0];
    if (!course) throw new Error(`教材 ${courseSlug} が見つかりません`);
    if (course.scope === "tenant" && !tenant) throw new Error("自社版の教材には --tenant を付けてください");
    const versionNo = typeof args.version === "string" ? Number(args.version) : null;
    const { rows: versions } = await db.query<{ id: string; version_no: number; status: string }>(
      versionNo
        ? "select id, version_no, status from public.course_versions where course_id = $1 and version_no = $2"
        : "select id, version_no, status from public.course_versions where id = $1",
      versionNo ? [course.id, versionNo] : [course.current_version_id],
    );
    const version = versions[0];
    if (!version) throw new Error("紐づける版が見つかりません（承認済みの版がない教材です）");
    if (version.status === "draft") throw new Error("下書きの版には付けられません（承認してから）");

    // --- 動画のチャプターと版のスライドの題名を比べる（はじめに・まとめを除く）
    const { rows: slides } = await db.query<{ title: string }>(
      "select title from public.slides where course_version_id = $1 order by position",
      [version.id],
    );
    const middle = meta.chapters.slice(1, -1).map((c) => c.title);
    const same = middle.length === slides.length && middle.every((t, i) => t === slides[i].title);

    const folder = tenant?.id ?? "shared";
    const key = `videos/${folder}/${version.id}/${sha256}.mp4`;
    const posterKey = poster ? `videos/${folder}/${version.id}/${sha256}.png` : null;
    console.log(`動画：${lesson}（${(mp4.length / 1024 / 1024).toFixed(1)} MB、${meta.total_seconds} 秒、チャプター ${meta.chapters.length}、sha256 ${sha256.slice(0, 12)}…）`);
    console.log(`紐づけ先：${course.title}（${courseSlug}）第${version.version_no}版（${version.status}）・${tenant ? `${tenant.name} 向け` : "全社共通"}`);
    console.log(`保存場所：${key}${posterKey ? ` ／ 表紙 ${posterKey}` : ""}`);
    if (!same) {
      console.log("【注意】動画のチャプターの題名が、この版のスライドの題名と合いません（動画が別の内容から作られています）");
      console.log(`  動画：${middle.join(" / ") || "（なし）"}`);
      console.log(`  版　：${slides.map((s) => s.title).join(" / ")}`);
      if (!args["allow-mismatch"]) throw new Error("合わない動画は入れません。この版から書き出し直すか、確認用なら --allow-mismatch を付けてください");
    }
    if (!execute) {
      console.log("確認だけです（何も変えていません）。置くときは --execute を付けてください");
      return;
    }

    // --- R2 に置く（同じ名前があれば、大きさが同じなら置いたものとして続ける）
    const put = async (k: string, body: Uint8Array, contentType: string) => {
      const found = await headObject(k);
      if (found) {
        if (found.size !== body.length) throw new Error(`R2 に同じ名前で大きさの違うファイルがあります：${k}`);
        console.log(`R2：すでにあります（${k}）`);
        return;
      }
      await putObject(k, body, { contentType, metadata: { sha256: createHash("sha256").update(body).digest("hex") }, overwrite: false });
      console.log(`R2：置きました（${k}）`);
    };
    await put(key, mp4, "video/mp4");
    if (poster && posterKey) await put(posterKey, poster, "image/png");

    // --- 記録（同じ版・同じ会社があれば差し替える）
    const { rows: saved } = await db.query<{ id: string; replaced: boolean }>(
      `insert into public.course_videos (course_version_id, partner_id, tenant_id, lesson_id, storage_path, poster_path, sha256,
                                         size_bytes, duration_sec, chapters, voice_credit, render_seconds, rendered_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13)
       on conflict (course_version_id, tenant_id) do update
         set lesson_id = excluded.lesson_id, storage_path = excluded.storage_path, poster_path = excluded.poster_path,
             sha256 = excluded.sha256, size_bytes = excluded.size_bytes, duration_sec = excluded.duration_sec,
             chapters = excluded.chapters, voice_credit = excluded.voice_credit, render_seconds = excluded.render_seconds,
             rendered_at = excluded.rendered_at, uploaded_at = now()
       returning id, (xmax <> 0) as replaced`,
      [
        version.id,
        tenant ? (await db.query<{ p: string }>("select partner_id p from public.tenants where id = $1", [tenant.id])).rows[0].p : null,
        tenant?.id ?? null,
        lesson,
        key,
        posterKey,
        sha256,
        mp4.length,
        meta.total_seconds,
        JSON.stringify(meta.chapters.map(({ index, title, start, end }) => ({ index, title, start, end }))),
        meta.voice_credit ?? null,
        render?.render_seconds != null ? Math.round(render.render_seconds) : null,
        render?.rendered_at ?? null,
      ],
    );
    console.log(`記録しました：course_videos ${saved[0].id}（${saved[0].replaced ? "差し替え" : "新規"}）`);
    if (meta.voice_credit) console.log(`クレジット：${meta.voice_credit}（受講画面の動画の下に表示されます）`);
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
