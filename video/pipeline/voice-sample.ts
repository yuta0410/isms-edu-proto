// 声の候補を比べるための試し音声（動画は作らない）。教材の冒頭（表紙と目次）のナレーションを、指定した声で作る（約30秒）
// 使い方: node pipeline/voice-sample.ts <動画ID> <出力名> <話者名> <スタイル名> [クレジット] [--segments=7]
//   例: node pipeline/voice-sample.ts phishing--smart-flow meimei-himari 冥鳴ひまり ノーマル "VOICEVOX:冥鳴ひまり"
//   出力: out/voice-samples/<出力名>.m4a（-15 LUFS にそろえる。声どうしを同じ音量で聞き比べるため）
// 区切りの間の無音は本番と同じ（同じ場面の中は segment_gap_seconds、場面の切り替わりは scene_tail＋scene_lead）
// data/voice.json は変えない（今の声のまま）。読み替え（data/reading-dict.json）は本番と同じものを使う
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LessonScript } from "../src/types.ts";
import { ROOT, readFormat, readJson } from "./lib.ts";
import { LOUDNESS } from "./loudness.ts";
import { applyReadings } from "./reading.ts";
import { VoicevoxProvider } from "./tts/voicevox.ts";

/** WAV（PCM）の fmt と data を取り出す */
const parseWav = (buf: Buffer) => {
  let off = 12;
  let fmt: Buffer | null = null;
  let data: Buffer | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") fmt = buf.subarray(off + 8, off + 8 + size);
    if (id === "data") data = buf.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("WAV の形式を読めません");
  return { fmt, data, byteRate: fmt.readUInt32LE(8), blockAlign: fmt.readUInt16LE(12) };
};

const wavFile = (fmt: Buffer, data: Buffer) => {
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(4 + 8 + fmt.length + 8 + data.length, 4);
  head.write("WAVE", 8, "ascii");
  const fh = Buffer.alloc(8);
  fh.write("fmt ", 0, "ascii");
  fh.writeUInt32LE(fmt.length, 4);
  const dh = Buffer.alloc(8);
  dh.write("data", 0, "ascii");
  dh.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, fh, fmt, dh, data]);
};

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const opt = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => a.slice(2).split("=") as [string, string]),
);
const [id, outName, speaker, style, credit] = args;
if (!id || !outName || !speaker || !style) {
  console.error(
    "使い方: node pipeline/voice-sample.ts <動画ID> <出力名> <話者名> <スタイル名> [クレジット] [--segments=7]",
  );
  process.exit(1);
}
// 声どうしで同じ文を比べるため、区切りの数で切る（既定7＝表紙と目次）
const limit = Number(opt.segments ?? 7);
const format = readFormat();
const script = readJson<LessonScript>(`public/lessons/${id}/script.json`);
const tts = new VoicevoxProvider({
  provider: "voicevox",
  speaker_name: speaker,
  style_name: style,
  speed: 1.0,
  pitch: 0,
  intonation: 1.0,
  credit: credit ?? null,
});
await tts.ready();

let fmt: Buffer | null = null;
let byteRate = 0;
let blockAlign = 2;
const parts: Buffer[] = [];
let sec = 0;
const silence = (s: number) => {
  const n = Math.round((s * byteRate) / blockAlign) * blockAlign;
  parts.push(Buffer.alloc(n));
  sec += s;
};
const texts: string[] = [];
outer: for (const [si, sc] of script.scenes.entries()) {
  if (si > 0) silence(format.scene_tail_seconds + format.scene_lead_seconds);
  for (const [gi, g] of sc.segments.entries()) {
    if (texts.length >= limit) break outer;
    if (gi > 0) silence(format.segment_gap_seconds);
    const r = await tts.synthesize(applyReadings(g.speech));
    const w = parseWav(r.wav);
    if (!fmt) {
      fmt = w.fmt;
      byteRate = w.byteRate;
      blockAlign = w.blockAlign;
    }
    parts.push(w.data);
    sec += w.data.length / byteRate;
    texts.push(g.text);
  }
}
if (!fmt) throw new Error("ナレーションがありません");

const dir = join(ROOT, "out", "voice-samples");
mkdirSync(dir, { recursive: true });
const raw = join(ROOT, "work", `voice-sample-${outName}.wav`);
mkdirSync(join(ROOT, "work"), { recursive: true });
writeFileSync(raw, wavFile(fmt, Buffer.concat(parts)));
const out = join(dir, `${outName}.m4a`);
const ff = spawnSync(
  "ffmpeg",
  [
    "-y",
    "-v",
    "error",
    "-i",
    raw,
    "-af",
    `loudnorm=I=${LOUDNESS.I}:TP=${LOUDNESS.TP}:LRA=${LOUDNESS.LRA},aresample=48000`,
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-metadata",
    `title=声の試し：${speaker}（${style}）`,
    "-metadata",
    `comment=${credit ?? ""}`,
    out,
  ],
  { stdio: "inherit" },
);
if (ff.status !== 0) throw new Error("ffmpeg で m4a にできませんでした");
console.log(`${speaker}（${style}） ${sec.toFixed(1)}秒・${texts.length}区切り → out/voice-samples/${outName}.m4a`);
