// 音量の正規化（-15 LUFS にそろえ、トゥルーピークを -1.2 dBTP 以下に抑える）。pipeline/render.ts から使う
// 流用元：YouTube動画生成/pipeline/loudness.ts（方式は同じ。単独で音声だけを直す機能と、回ごとの記録の部分は外した）
//
// 方式
// 1. ffmpeg の loudnorm（2パス・線形）で -15 LUFS にそろえる。上げた後のピークが目標を超えるなら、先にリミッターを掛ける
// 2. その後ろに、4倍のオーバーサンプリングで仕上げのリミッター（短いピークだけを抑える処理）を掛ける
// 3. AAC（動画の音声の圧縮形式）に変換したあと、ebur128 でトゥルーピーク（サンプルの間も含めた本当の最大値）と音量を測る
// 4. ピークが上限を超えたらリミッターの上限を下げて、音量が下限を下回ったら全体を上げて、やり直す（最大5回）
// 5. 各回の結果は work/logs/loudness.jsonl に残す
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { ROOT, round } from "./lib.ts";

export const LOUDNESS = { I: -15, TP: -2.0, LRA: 11 };
/** 書き出し後のトゥルーピークの上限（check.ts の基準 -1.0 より余裕をとる） */
export const TP_LIMIT = -1.2;
/** 音量の下限・上限（check.ts の基準 -16〜-14 より余裕をとる） */
export const LUFS_FLOOR = -15.8;
export const LUFS_CEIL = -14.2;
const MAX_ATTEMPTS = 5; // 1回目＋やり直し4回
/** 仕上げのリミッターの最初の上限（サンプルの値。AAC で少し上がる分を見込む） */
const FIRST_CEIL_DB = -1.8;

/** check.ts と同じ測り方（ebur128）で、統合ラウドネスとトゥルーピークを測る */
export const measureEbur128 = (file: string) => {
  const log = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"],
    { encoding: "utf8" },
  ).stderr;
  const summary = log.slice(log.lastIndexOf("Summary:"));
  return {
    lufs: Number(summary.match(/I:\s+(-?[\d.]+) LUFS/)?.[1]),
    peak: Number(summary.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1]),
  };
};

/** loudnorm で測るだけ（入力の値を返す）。pre は loudnorm の前に掛けるフィルタ */
const measureLoudnorm = (file: string, target: string, pre = "") => {
  const log = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      file,
      "-af",
      `${pre}loudnorm=${target}:print_format=json`,
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  ).stderr;
  return JSON.parse(log.slice(log.lastIndexOf("{"), log.lastIndexOf("}") + 1)) as Record<
    string,
    string
  >;
};

const limiter = (ceilDb: number) =>
  `aresample=192000,alimiter=limit=${Math.max(0.0625, 10 ** (ceilDb / 20)).toFixed(4)}:level=0:attack=1:release=60:asc=1,aresample=48000`;

export type Attempt = {
  n: number;
  method: string;
  gain_db: number;
  limiter_ceiling_db: number;
  after_lufs: number;
  after_true_peak: number;
  ok: boolean;
};

/** firstCeilDb・tpLimit：やり直しの動きを確かめるテスト用（ふだんは指定しない） */
export const normalizeLoudness = (
  src: string,
  dst: string,
  label = "",
  firstCeilDb = FIRST_CEIL_DB,
  tpLimit = TP_LIMIT,
) => {
  const target = `I=${LOUDNESS.I}:TP=${LOUDNESS.TP}:LRA=${LOUDNESS.LRA}`;
  let m = measureLoudnorm(src, target);
  const gain = LOUDNESS.I - Number(m.input_i);
  let pre = "";
  // 上げた後のピークが目標を超えるなら、先にピークを抑えて loudnorm を必ず線形で動かす
  const preDb = LOUDNESS.TP - gain - 1.0;
  if (Number(m.input_tp) > preDb) {
    pre = `${limiter(preDb)},`;
    m = measureLoudnorm(src, target, pre);
  }
  const measured = `measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}`;
  const attempts: Attempt[] = [];
  let gainDb = 0;
  let ceilDb = firstCeilDb;
  let method = "1回目（loudnorm＋仕上げのリミッター）";
  // 目安（余裕をとった上限）には届かなくても、機械チェックの基準（-16〜-14 LUFS・-1.0 dBTP 以下）に収まった回の控え
  const spare = dst + ".spare.mp4";
  let spareAtt: Attempt | null = null;
  for (let n = 1; n <= MAX_ATTEMPTS; n++) {
    const tmp = dst + ".tmp.mp4";
    execFileSync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      src,
      "-af",
      `${pre}loudnorm=${target}:${measured}:linear=true${gainDb ? `,volume=${gainDb}dB` : ""},${limiter(ceilDb)}`,
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      tmp,
    ]);
    const a = measureEbur128(tmp);
    const ok = a.peak <= tpLimit && a.lufs >= LUFS_FLOOR && a.lufs <= LUFS_CEIL;
    const att: Attempt = {
      n,
      method,
      gain_db: round(gainDb),
      limiter_ceiling_db: round(ceilDb),
      after_lufs: a.lufs,
      after_true_peak: a.peak,
      ok,
    };
    attempts.push(att);
    mkdirSync(join(ROOT, "work", "logs"), { recursive: true });
    appendFileSync(
      join(ROOT, "work", "logs", "loudness.jsonl"),
      JSON.stringify({ at: new Date().toISOString(), lesson: label, ...att }) + "\n",
    );
    console.log(
      `  音量 ${n}回目：${method} → ${a.lufs} LUFS・${a.peak} dBTP ${ok ? "OK" : "基準外"}`,
    );
    const passCheck = a.peak <= -1.0 && a.lufs >= -16 && a.lufs <= -14;
    if (ok || n === MAX_ATTEMPTS) {
      if (existsSync(dst)) rmSync(dst);
      if (!ok && !passCheck && spareAtt) {
        renameSync(spare, dst);
        rmSync(tmp);
        attempts.push({
          ...spareAtt,
          n: n + 1,
          method: `機械チェックの基準に収まった ${spareAtt.n}回目を使う`,
        });
        console.log(
          `  音量：${spareAtt.n}回目（${spareAtt.after_lufs} LUFS・${spareAtt.after_true_peak} dBTP）を使います`,
        );
      } else renameSync(tmp, dst);
      if (existsSync(spare)) rmSync(spare);
      break;
    }
    if (passCheck && !spareAtt) {
      renameSync(tmp, spare);
      spareAtt = att;
    } else rmSync(tmp);
    const why: string[] = [];
    if (a.peak > tpLimit) {
      // 今の上限が実際のピークより上なら効いていないので、実際のピークを起点に下げる
      ceilDb = Math.min(ceilDb, a.peak) - (a.peak - tpLimit) - 0.5;
      why.push(
        `ピーク ${a.peak} が上限 ${tpLimit} を超えた → リミッターの上限を ${round(ceilDb)} dB に下げる`,
      );
    }
    if (a.lufs < LUFS_FLOOR) {
      gainDb += LOUDNESS.I - a.lufs;
      why.push(
        `音量 ${a.lufs} が下限 ${LUFS_FLOOR} を下回った → 全体を ${round(gainDb)} dB 上げる（ピークはリミッターで抑える）`,
      );
    } else if (a.lufs > LUFS_CEIL) {
      gainDb -= a.lufs - LOUDNESS.I;
      why.push(`音量 ${a.lufs} が上限 ${LUFS_CEIL} を超えた → 全体を ${round(gainDb)} dB にする`);
    }
    method = `${n + 1}回目（${why.join("・")}）`;
  }
  const last = attempts.at(-1)!;
  return {
    before_lufs: Number(m.input_i),
    before_true_peak: Number(m.input_tp),
    after_lufs: last.after_lufs,
    after_true_peak: last.after_true_peak,
    pre_limiter_db: pre ? round(preDb) : null,
    gain_db: last.gain_db,
    limiter_ceiling_db: last.limiter_ceiling_db,
    retries: attempts.length - 1,
    attempts,
    method_version: 2,
    target_lufs: LOUDNESS.I,
    target_true_peak: LOUDNESS.TP,
  };
};
