// 字幕：タイムラインの captions（ナレーションの区切りの時刻から作る）を画面下に出す。強調語は色を変える
// 流用元：YouTube動画生成/remotion/src/captions/Captions.tsx。研修向けに、弾む動きをやめて短いフェードだけにした
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { Caption } from "../types.ts";
import { FONT, FRAME, THEME } from "../theme.ts";

const splitEmphasis = (text: string, emphasis: string[]) => {
  if (!emphasis.length) return [{ s: text, em: false }];
  const re = new RegExp(
    `(${emphasis.map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
  );
  return text
    .split(re)
    .filter(Boolean)
    .map((s) => ({ s, em: emphasis.includes(s) }));
};

export const Captions: React.FC<{ captions: Caption[] }> = ({ captions }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const cur = captions.find((c) => t >= c.start && t < c.end);
  if (!cur) return null;
  const local = frame - Math.round(cur.start * fps);
  const op = interpolate(local, [0, 4], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <div
        style={{
          position: "absolute",
          top: FRAME.captionTop,
          left: 200,
          right: 200,
          display: "flex",
          justifyContent: "center",
        }}
      >
        <div
          style={{
            fontFamily: FONT,
            fontWeight: 500,
            fontSize: 44,
            lineHeight: 1.45,
            color: "#ffffff",
            textAlign: "center",
            background: THEME.captionBg,
            borderRadius: THEME.radius,
            padding: "10px 32px",
            opacity: op,
            whiteSpace: "pre-line",
          }}
        >
          {splitEmphasis(cur.text, cur.emphasis).map((p, i) => (
            <span key={i} style={p.em ? { color: "#ffc58f", fontWeight: 700 } : undefined}>
              {p.s}
            </span>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
};
