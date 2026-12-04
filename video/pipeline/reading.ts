// 読み替え辞書（data/reading-dict.json）
// 単独で使うと、語の読みを確かめられる: node pipeline/reading.ts ISMS 誤送信 "スマホ等を"
import { readJson } from "./lib.ts";

type Entry = { from: string; to: string; regex?: boolean };

export const loadReadingDict = () =>
  readJson<{ entries: Entry[] }>("data/reading-dict.json").entries;

/** 音声合成に渡す文に、読み替えを当てる（字幕の文は変えない） */
export const applyReadings = (text: string, entries = loadReadingDict()) =>
  entries.reduce(
    (s, e) => (e.regex ? s.replace(new RegExp(e.from, "g"), e.to) : s.split(e.from).join(e.to)),
    text,
  );

if (import.meta.main) {
  const { createProvider } = await import("./tts/index.ts");
  const tts = createProvider();
  await tts.ready();
  for (const w of process.argv.slice(2)) {
    const r = applyReadings(w);
    console.log(`${w}${r !== w ? `（→ ${r}）` : ""} → ${await tts.reading(r)}`);
  }
}
