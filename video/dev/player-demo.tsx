// 部品の動作確認用のページ（本線には入れない）。npm run player-demo → http://localhost:3002
// 上：V06 のプレビュー（教材データから、その場で組み立てる）／下：V07 の受講用の再生（MP4 と Player を切り替え）
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { COURSES } from "../../constants/courses.ts";
import { LessonPlayer, LessonPreview, type LessonVideoEvent } from "../src/player/index.ts";
import type { LessonTimeline } from "../src/types.ts";
import { loadVideoFonts } from "../src/fonts.ts";

loadVideoFonts();
import chapters from "../out/password-mfa--d.chapters.json";

const ID = "password-mfa--d";

const App = () => {
  const course = COURSES.find((c) => c.id === "password-mfa")!;
  const [title, setTitle] = useState(course.slides[0].title);
  const [mode, setMode] = useState<"mp4" | "player">("mp4");
  const [timeline, setTimeline] = useState<LessonTimeline | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const onEvent = (e: LessonVideoEvent) => {
    const { ranges, ...rest } = e as LessonVideoEvent & { ranges?: unknown };
    setLog((l) =>
      [
        `${new Date().toLocaleTimeString()} ${JSON.stringify(rest)}${ranges ? ` ranges=${JSON.stringify(ranges)}` : ""}`,
        ...l,
      ].slice(0, 30),
    );
    (window as unknown as { __events: LessonVideoEvent[] }).__events.push(e);
  };
  if (mode === "player" && !timeline)
    fetch(`/lessons/${ID}/timeline.json`)
      .then((r) => r.json())
      .then(setTimeline);
  const edited = {
    ...course,
    slides: course.slides.map((s, i) => (i === 0 ? { ...s, title } : s)),
  };
  return (
    <div
      style={{ fontFamily: "sans-serif", maxWidth: 960, margin: "16px auto", padding: "0 12px" }}
    >
      <h2>V06 プレビュー</h2>
      <label>
        1枚目のスライドの題名：
        <input
          id="title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          style={{ width: 360 }}
        />
      </label>
      <LessonPreview course={edited} />
      <h2>V07 受講用の再生</h2>
      <label>
        <input type="radio" checked={mode === "mp4"} onChange={() => setMode("mp4")} /> MP4
      </label>
      <label>
        <input type="radio" checked={mode === "player"} onChange={() => setMode("player")} /> Player
      </label>
      {mode === "mp4" ? (
        <LessonPlayer
          key="mp4"
          source={{
            kind: "mp4",
            src: `/out/${ID}.mp4`,
            chapters: chapters.chapters,
            duration: chapters.total_seconds,
            poster: `/out/${ID}-start.png`,
          }}
          onEvent={onEvent}
          onComplete={() => onEvent({ type: "seek_blocked", requested: -1, position: -1 })}
          progressIntervalSec={10}
        />
      ) : timeline ? (
        <LessonPlayer
          key="player"
          source={{ kind: "player", timeline, assetBase: `/lessons/${ID}` }}
          onEvent={onEvent}
          progressIntervalSec={10}
        />
      ) : (
        <p>読み込み中…</p>
      )}
      <pre id="log" style={{ fontSize: 11, whiteSpace: "pre-wrap" }}>
        {log.join("\n")}
      </pre>
    </div>
  );
};

(window as unknown as { __events: unknown[] }).__events = [];
createRoot(document.getElementById("root")!).render(<App />);
