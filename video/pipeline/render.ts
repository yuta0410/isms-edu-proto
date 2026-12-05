// 研修動画を MP4 に書き出す（ナレーション済みの timeline.json が必要）
// 使い方: node pipeline/render.ts <教材ID> [--policy=<規定ID>] [--stills-only]
// - 映像は区間（formats/training.json の render_chunk_frames コマ）ごとに別のプロセスで書き出してつなぐ（メモリ16GBのPC向け）。
//   書き出し済みの区間は work/render/<動画ID>/ に残し、止まっても続きから再開する（中身が変わったら作り直す）
// - 音声は全体を1回で書き出し、-15 LUFS にそろえる（pipeline/loudness.ts）
// - チャプターを MP4 に埋め込み、out/<動画ID>.chapters.json にも書く（受講画面のチャプター一覧用）
// - 確認用の静止画（スタート・途中・最後）を out/<動画ID>-{start,mid,end}.png に保存する
// 書き出しの設定：同時実行数 1、ポート 3001。--gl=angle は3D部品（THREE_VISUALS）を使う動画のときだけ付ける（2Dだけなら不要）
// 書き出し用のサーバー（video/worker）では環境変数で変える：RENDER_CONCURRENCY（同時実行数）・RENDER_CHUNK_FRAMES（区間のコマ数）・
//   RENDER_STILLS（作る静止画。例 "start"。空なら作らない）・REMOTION_PORT。指定しなければ手元の書き出しと同じ
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import type { LessonTimeline } from "../src/types.ts";
import { ROOT, lessonId, parseArgs, readFormat, readJson, round, writeJson } from "./lib.ts";
import { LOUDNESS, normalizeLoudness } from "./loudness.ts";

const q = (s: string) => `"${s}"`;

/** 3D（Three.js）を使う図解の名前。今はなし（V05b で追加したらここに足す）。これを使う動画だけ --gl=angle を付ける */
export const THREE_VISUALS = new Set<string>([]);

const uses3d = (t: LessonTimeline) =>
  t.script.scenes.some((s) => THREE_VISUALS.has(String(s.props.visual ?? "")));

/** remotion の CLI を呼ぶ（Windows では npx は .cmd なので shell 経由。引数はこちらで作った値だけ） */
const remotion = (args: string[]) => {
  const t0 = Date.now();
  execFileSync("npx", ["remotion", ...args], { cwd: ROOT, stdio: "inherit", shell: true });
  return (Date.now() - t0) / 1000;
};

const countFrames = (file: string) =>
  Number.parseFloat(
    spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-count_packets",
        "-show_entries",
        "stream=nb_read_packets",
        "-of",
        "csv=p=0",
        file,
      ],
      { encoding: "utf8" },
    ).stdout.trim(),
  ) || 0;

/** 区間を作り直すべきかを決める値（タイムライン・音声・src の中身） */
const inputsKey = (id: string, chunk: number) => {
  const h = createHash("sha1");
  h.update(`${chunk}|`);
  h.update(readFileSync(join(ROOT, "public", "lessons", id, "timeline.json")));
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else h.update(e.name).update(readFileSync(p));
    }
  };
  walk(join(ROOT, "src"));
  return h.digest("hex");
};

/** ffmpeg のメタデータ形式のチャプター */
const ffChapters = (t: LessonTimeline) =>
  ";FFMETADATA1\n" +
  `title=${t.script.title}\n` +
  t.chapters
    .map(
      (c) =>
        `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(c.start * 1000)}\nEND=${Math.round(c.end * 1000)}\ntitle=${c.title}\n`,
    )
    .join("");

/** 環境変数の正の整数（なければ既定値） */
const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const render = (id: string, stillsOnly = false) => {
  const timeline = readJson<LessonTimeline>(`public/lessons/${id}/timeline.json`);
  if (timeline.draft)
    throw new Error(
      `${id} はまだナレーションがありません（仮の長さ）。先に node pipeline/narrate.ts を実行してください`,
    );
  const format = readFormat();
  const chunkFrames = envInt("RENDER_CHUNK_FRAMES", format.render_chunk_frames);
  const concurrency = envInt("RENDER_CONCURRENCY", 1);
  const out = join(ROOT, "out");
  const work = join(ROOT, "work", "render", id);
  mkdirSync(out, { recursive: true });
  mkdirSync(work, { recursive: true });
  const propsFile = join(work, "props.json");
  writeFileSync(propsFile, JSON.stringify({ lessonId: id, timeline: null }));
  // Remotion が内部で使うポートは 3001 を明示する（3000 は本線の開発サーバー）
  const gl = uses3d(timeline) ? "angle" : null;
  const base = [
    `--props=${q(propsFile)}`,
    ...(gl ? [`--gl=${gl}`] : []),
    "--log=warn",
    `--port=${envInt("REMOTION_PORT", 3001)}`,
  ];
  const total = Math.ceil(timeline.total_seconds * timeline.fps);
  const mp4 = join(out, `${id}.mp4`);

  if (!stillsOnly) {
    const key = inputsKey(id, chunkFrames);
    const manifest = join(work, "manifest.json");
    if (!existsSync(manifest) || JSON.parse(readFileSync(manifest, "utf8")).key !== key) {
      for (const f of readdirSync(work))
        if (f !== "props.json") rmSync(join(work, f), { force: true });
      writeFileSync(manifest, JSON.stringify({ key, total_frames: total }, null, 2));
    }
    const ranges: [number, number][] = [];
    for (let a = 0; a < total; a += chunkFrames)
      ranges.push([a, Math.min(total, a + chunkFrames) - 1]);
    let sec = 0;
    let reused = 0;
    const partFile = ([a, b]: [number, number]) =>
      join(work, `part_${String(a).padStart(6, "0")}_${String(b).padStart(6, "0")}.mp4`);
    for (const [i, r] of ranges.entries()) {
      const f = partFile(r);
      if (existsSync(f) && countFrames(f) === r[1] - r[0] + 1) {
        reused++;
        continue;
      }
      console.log(`区間 ${i + 1}/${ranges.length}：コマ ${r[0]}〜${r[1]}`);
      const tmp = f.replace(/\.mp4$/, ".tmp.mp4");
      rmSync(tmp, { force: true });
      sec += remotion([
        "render",
        "Lesson",
        q(tmp),
        `--frames=${r[0]}-${r[1]}`,
        `--concurrency=${concurrency}`,
        "--codec=h264",
        "--muted",
        ...base,
      ]);
      const got = countFrames(tmp);
      if (got !== r[1] - r[0] + 1) throw new Error(`区間 ${r[0]}〜${r[1]} のコマ数が ${got}`);
      renameSync(tmp, f);
    }
    const wav = join(work, "audio.wav");
    if (!existsSync(wav)) {
      console.log("音声を全体で書き出します");
      sec += remotion(["render", "Lesson", q(join(work, "audio.tmp.wav")), "--codec=wav", ...base]);
      renameSync(join(work, "audio.tmp.wav"), wav);
    }
    // 映像を無変換でつなぎ、音声と合わせる
    const list = join(work, "concat.txt");
    writeFileSync(
      list,
      ranges.map((r) => `file '${partFile(r).replace(/\\/g, "/")}'`).join("\n") + "\n",
    );
    const raw = join(work, "video.raw.mp4");
    execFileSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-r",
        String(timeline.fps),
        "-i",
        list,
        "-i",
        wav,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "320k",
        raw,
      ],
      { stdio: "inherit" },
    );
    const frames = countFrames(raw);
    if (frames !== total) throw new Error(`つないだ映像のコマ数が ${frames}（期待 ${total}）`);

    const t0 = Date.now();
    const normalized = join(work, "video.norm.mp4");
    const loud = normalizeLoudness(raw, normalized, id);
    const normSec = (Date.now() - t0) / 1000;
    // チャプターを埋め込む（映像・音声はコピー）
    const meta = join(work, "chapters.txt");
    writeFileSync(meta, ffChapters(timeline));
    execFileSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        normalized,
        "-i",
        meta,
        "-map_metadata",
        "1",
        "-map_chapters",
        "1",
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        mp4,
      ],
      { stdio: "inherit" },
    );
    rmSync(normalized);
    writeJson(`out/${id}.chapters.json`, {
      lesson_id: id,
      title: timeline.script.title,
      total_seconds: timeline.total_seconds,
      chapters: timeline.chapters,
      voice_credit: timeline.voice?.credit ?? null,
    });
    writeJson(`out/${id}.render.json`, {
      lesson_id: id,
      rendered_at: new Date().toISOString(),
      video_seconds: timeline.total_seconds,
      render_seconds: round(sec),
      loudnorm_seconds: round(normSec),
      seconds_per_video_second: round(sec / timeline.total_seconds),
      settings: {
        concurrency,
        gl: gl ?? "指定なし（2Dのみ）",
        codec: "h264",
        chunk_frames: chunkFrames,
        parts: ranges.length,
        reused,
      },
      machine: {
        cpu: cpus()[0]?.model.trim(),
        threads: cpus().length,
        memory_gb: Math.round(totalmem() / 2 ** 30),
      },
      loudness: loud,
    });
    console.log(
      `書き出し ${sec.toFixed(0)}秒・音量 ${loud.before_lufs} → ${LOUDNESS.I} LUFS（${normSec.toFixed(1)}秒） → out/${id}.mp4`,
    );
  }

  // 確認用の静止画：スタート（表紙が出そろった所）・途中・最後（クレジット）
  const wanted = process.env.RENDER_STILLS;
  const stills = ([
    ["start", Math.round(timeline.fps * 2.5)],
    ["mid", Math.round(total / 2)],
    ["end", total - Math.round(timeline.fps * 1.5)],
  ] as [string, number][]).filter(([name]) => wanted === undefined || wanted.split(",").includes(name));
  for (const [name, frame] of stills)
    remotion(["still", "Lesson", q(join(out, `${id}-${name}.png`)), `--frame=${frame}`, ...base]);
  console.log(`確認用の静止画 → out/${id}-{start,mid,end}.png`);
};

if (import.meta.main) {
  const { courseId, policyId, flags } = parseArgs();
  if (!courseId) {
    console.error("使い方: node pipeline/render.ts <教材ID> [--policy=<規定ID>] [--stills-only]");
    process.exit(1);
  }
  render(lessonId(courseId, policyId), flags.has("--stills-only"));
}
