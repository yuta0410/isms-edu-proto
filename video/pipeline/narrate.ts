// 動画台本のナレーションを、区切りごとに音声にする。音声の長さから、字幕とチャプターの時刻を合わせたタイムラインを作り直す
// 使い方: node pipeline/narrate.ts <教材ID> [--policy=<規定ID>] [--force]
//   出力: public/lessons/<動画ID>/audio/<区切りID>.wav、narration.json（区切りごとの長さ・読み）、timeline.json
//   文と声が前回と同じ区切りは作り直さない（--force で全部作り直す）
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildTimeline } from "../src/script/timeline.ts";
import type { LessonScript, VoiceInfo } from "../src/types.ts";
import { ROOT, lessonId, parseArgs, readFormat, readJson, round, writeJson } from "./lib.ts";
import { applyReadings } from "./reading.ts";
import { makeScript } from "./script.ts";
import { createProvider, readVoiceConfig } from "./tts/index.ts";
import { wavDuration } from "./tts/provider.ts";

export type NarrationFile = {
  lesson_id: string;
  voice: VoiceInfo;
  voice_key: string;
  created_at: string;
  total_speech_seconds: number;
  segments: Record<
    string,
    {
      file: string;
      duration: number;
      text: string;
      speech: string;
      reading: string | null;
      key: string;
    }
  >;
};

export const narrate = async (id: string, force = false) => {
  const script = readJson<LessonScript>(`public/lessons/${id}/script.json`);
  const config = readVoiceConfig();
  const tts = createProvider(config);
  await tts.ready();
  const voiceKey = JSON.stringify(config);
  const dir = join(ROOT, "public", "lessons", id, "audio");
  mkdirSync(dir, { recursive: true });
  const prevPath = join(ROOT, "public", "lessons", id, "narration.json");
  const prev = existsSync(prevPath)
    ? (JSON.parse(readFileSync(prevPath, "utf8")) as NarrationFile)
    : null;

  const segments: NarrationFile["segments"] = {};
  let made = 0;
  for (const sc of script.scenes)
    for (const s of sc.segments) {
      const speech = applyReadings(s.speech);
      const key = createHash("sha1").update(`${voiceKey}\n${speech}`).digest("hex").slice(0, 12);
      const file = `${s.id}.wav`;
      const old = prev?.segments[s.id];
      if (!force && old?.key === key && existsSync(join(dir, file))) {
        segments[s.id] = { ...old, text: s.text };
        continue;
      }
      const r = await tts.synthesize(speech);
      writeFileSync(join(dir, file), r.wav);
      segments[s.id] = {
        file,
        duration: round(wavDuration(r.wav)),
        text: s.text,
        speech,
        reading: r.reading,
        key,
      };
      made++;
      console.log(`${s.id} ${r.duration.toFixed(2)}秒 ${speech}`);
    }

  const narration: NarrationFile = {
    lesson_id: id,
    voice: tts.voice(),
    voice_key: voiceKey,
    created_at: new Date().toISOString(),
    total_speech_seconds: round(Object.values(segments).reduce((a, s) => a + s.duration, 0)),
    segments,
  };
  writeJson(`public/lessons/${id}/narration.json`, narration);

  const format = readFormat();
  const audio = Object.fromEntries(
    Object.entries(segments).map(([k, v]) => [
      k,
      { duration: v.duration, file: `lessons/${id}/audio/${v.file}` },
    ]),
  );
  const timeline = buildTimeline({ script, format, audio, voice: tts.voice() });
  writeJson(`public/lessons/${id}/timeline.json`, timeline);
  const sec = timeline.total_seconds;
  const range =
    sec < format.min_seconds ? "（短すぎ）" : sec > format.max_seconds ? "（長すぎ）" : "";
  console.log(
    `ナレーション：新しく作った区切り ${made}・全 ${Object.keys(segments).length}。動画の長さ ${Math.floor(sec / 60)}分${Math.round(sec % 60)}秒${range} → public/lessons/${id}/timeline.json`,
  );
  return timeline;
};

if (import.meta.main) {
  const { courseId, policyId, flags } = parseArgs();
  if (!courseId) {
    console.error("使い方: node pipeline/narrate.ts <教材ID> [--policy=<規定ID>] [--force]");
    process.exit(1);
  }
  await makeScript(courseId, policyId);
  await narrate(lessonId(courseId, policyId), flags.has("--force"));
}
