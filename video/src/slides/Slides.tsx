// スライド風の場面部品（パワーポイントのような2D）
// - 流用元：YouTube動画生成/remotion/src/slides/Slides.tsx（Title / Bullets / Flow / Compare / Cta）。
//   研修向けに書き直した：明るい背景・落ち着いた紺・角丸は小さめ・動きは控えめ。3D（Three.js）は使わない
// - 文字はすべて台本の props から受け取る（映像に焼き込まない）
// - 項目を出すタイミングは、ナレーションの区切り（cue）に合わせる。区切りがない項目は場面の頭から順に出す
import type React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import type { PolicyEmphasis, SlideLayout } from "../types.ts";
import { FONT, FRAME, THEME, sides } from "../theme.ts";
import { FULL_VISUALS, FULL_W, VH, VISUALS, VW } from "../visuals/Visuals.tsx";

/** 場面の中での時間の情報（フレームは場面の先頭から） */
export type SceneTiming = {
  /** i 番目の項目を出すフレーム（ナレーションの区切りの開始） */
  cues: (number | null)[];
  /** i 番目の項目を読んでいる間のフレームの範囲（その項目を強調する） */
  active: ([number, number] | null)[];
  /** 「当社ルール」を出すフレーム。出さないときは null */
  emphasisAt: number | null;
  emphasis: PolicyEmphasis[];
  durationInFrames: number;
  /** クレジット（例：VOICEVOX:〇〇） */
  credit: string | null;
};

export type PartProps = { props: Record<string, unknown>; timing: SceneTiming };

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const strs = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** 出てくる割合（0→1）。at のフレームから 10 フレームでなめらかに */
const useAppear = (at: number | null, len = 10) => {
  const frame = useCurrentFrame();
  if (at == null) return 0;
  return interpolate(frame, [at, at + len], [0, 1], {
    ...clamp,
    easing: (x) => 1 - Math.pow(1 - x, 3),
  });
};

/** 区切りがない項目は、場面の頭から少しずつずらして出す */
const cueOf = (timing: SceneTiming, i: number) => timing.cues[i] ?? 8 + i * 6;

const useActive = (timing: SceneTiming, i: number) => {
  const frame = useCurrentFrame();
  const r = timing.active[i];
  return !!r && frame >= r[0] && frame < r[1];
};

// ---------- 共通の部品 ----------
const Heading: React.FC<{ text: string; label?: string }> = ({ text, label }) => {
  const p = useAppear(0, 12);
  return (
    <div
      style={{
        position: "absolute",
        left: FRAME.padX,
        right: FRAME.padX,
        top: FRAME.headerTop,
        opacity: p,
      }}
    >
      {label && (
        <div
          style={{
            fontFamily: FONT,
            fontWeight: 500,
            fontSize: 26,
            color: THEME.primary,
            letterSpacing: "0.08em",
            marginBottom: 8,
          }}
        >
          {label}
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
        <div style={{ width: 8, height: 58, background: THEME.primary, borderRadius: 2 }} />
        <div
          style={{
            fontFamily: FONT,
            fontWeight: 700,
            fontSize: 54,
            lineHeight: 1.25,
            color: THEME.text,
          }}
        >
          {text}
        </div>
      </div>
      <div style={{ marginTop: 20, height: 2, background: THEME.border }} />
    </div>
  );
};

/** 番号つきの項目（箇条書き・目次・まとめで共通） */
const ItemRow: React.FC<{
  mark: React.ReactNode;
  text: string;
  p: number;
  active: boolean;
  size?: number;
}> = ({ mark, text, p, active, size = 42 }) => (
  <div
    style={{
      display: "flex",
      alignItems: "center",
      gap: 28,
      padding: "22px 30px",
      background: active ? THEME.primarySoft : THEME.surface,
      borderLeft: `6px solid ${active ? THEME.primary : THEME.border}`,
      borderRadius: THEME.radius,
      opacity: p,
      transform: `translateY(${(1 - p) * 14}px)`,
    }}
  >
    <div
      style={{
        flex: "0 0 auto",
        width: 56,
        height: 56,
        borderRadius: 4,
        background: active ? THEME.primary : "#ffffff",
        border: `2px solid ${THEME.primary}`,
        color: active ? "#ffffff" : THEME.primary,
        fontFamily: FONT,
        fontWeight: 700,
        fontSize: 30,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {mark}
    </div>
    <div
      style={{
        fontFamily: FONT,
        fontWeight: active ? 700 : 500,
        fontSize: size,
        lineHeight: 1.4,
        color: THEME.text,
      }}
    >
      {text}
    </div>
  </div>
);

/** 「当社ルール」の強調（ラベル＋規定の条番号）。自社規定を反映した箇所だけに出す */
export const RuleCallout: React.FC<{ e: PolicyEmphasis; at: number; compact?: boolean }> = ({
  e,
  at,
  compact,
}) => {
  const p = useAppear(at, 12);
  const parts = e.text.split(/(【[^】]+】)/).filter(Boolean);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "stretch",
        background: THEME.ruleSoft,
        border: `2px solid ${THEME.rule}`,
        borderRadius: THEME.radius,
        opacity: p,
        transform: `translateY(${(1 - p) * 14}px)`,
        overflow: "hidden",
      }}
    >
      <div
        style={{
          flex: "0 0 auto",
          background: THEME.rule,
          color: "#ffffff",
          fontFamily: FONT,
          fontWeight: 700,
          fontSize: compact ? 26 : 30,
          padding: compact ? "14px 22px" : "18px 28px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center",
          gap: 4,
          minWidth: compact ? 150 : 190,
        }}
      >
        <div>当社ルール</div>
        {e.article && (
          <div style={{ fontWeight: 500, fontSize: compact ? 22 : 24 }}>規定 {e.article}</div>
        )}
      </div>
      <div
        style={{
          padding: compact ? "14px 26px" : "20px 32px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          gap: 6,
        }}
      >
        <div
          style={{
            fontFamily: FONT,
            fontWeight: 700,
            fontSize: compact ? 32 : 40,
            lineHeight: 1.35,
            color: THEME.text,
          }}
        >
          {parts.map((s, i) =>
            s.startsWith("【") ? (
              <span key={i} style={{ color: THEME.rule }}>
                {s.slice(1, -1)}
              </span>
            ) : (
              <span key={i}>{s}</span>
            ),
          )}
        </div>
        {!compact && (
          <div style={{ fontFamily: FONT, fontWeight: 400, fontSize: 24, color: THEME.sub }}>
            出典：{e.source}
          </div>
        )}
      </div>
    </div>
  );
};

const Rules: React.FC<{ timing: SceneTiming }> = ({ timing }) =>
  timing.emphasisAt != null && timing.emphasis.length ? (
    <div
      style={{
        position: "absolute",
        left: FRAME.padX,
        right: FRAME.padX,
        bottom: 1080 - FRAME.contentBottom,
        display: "flex",
        flexDirection: "column",
        gap: 14,
      }}
    >
      {timing.emphasis.map((e, i) => (
        <RuleCallout
          key={i}
          e={e}
          at={timing.emphasisAt! + i * 8}
          compact={timing.emphasis.length > 1}
        />
      ))}
    </div>
  ) : null;

// ---------- 1. 表紙 ----------
const Title: React.FC<PartProps> = ({ props }) => {
  const p = useAppear(4, 16);
  const q = useAppear(16, 16);
  return (
    <AbsoluteFill style={{ background: THEME.primary }}>
      <div
        style={{
          position: "absolute",
          right: 0,
          top: 0,
          bottom: 0,
          width: 560,
          background: THEME.primaryDark,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {/* 盾と鍵穴の線画（情報セキュリティの印。コードで描く） */}
        <svg width={260} height={300} viewBox="0 0 260 300" style={{ opacity: 0.35 * q }}>
          <path
            d="M130 14 L236 54 V138 C236 210 190 260 130 286 C70 260 24 210 24 138 V54 Z"
            fill="none"
            stroke="#ffffff"
            strokeWidth={8}
            strokeLinejoin="round"
          />
          <circle cx={130} cy={130} r={26} fill="none" stroke="#ffffff" strokeWidth={8} />
          <line
            x1={130}
            y1={156}
            x2={130}
            y2={204}
            stroke="#ffffff"
            strokeWidth={8}
            strokeLinecap="round"
          />
        </svg>
      </div>
      <div
        style={{
          position: "absolute",
          left: 150,
          top: 0,
          width: 1180,
          height: FRAME.contentBottom,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
        }}
      >
        {str(props.kicker) && (
          <div
            style={{
              alignSelf: "flex-start",
              fontFamily: FONT,
              fontWeight: 500,
              fontSize: 30,
              color: "#ffffff",
              border: "2px solid rgba(255,255,255,0.7)",
              borderRadius: 4,
              padding: "6px 20px",
              opacity: p,
            }}
          >
            {str(props.kicker)}
          </div>
        )}
        <div
          style={{
            marginTop: 36,
            fontFamily: FONT,
            fontWeight: 700,
            fontSize: 84,
            lineHeight: 1.25,
            color: "#ffffff",
            opacity: p,
            transform: `translateY(${(1 - p) * 16}px)`,
          }}
        >
          {str(props.title)}
        </div>
        <div style={{ marginTop: 34, height: 4, width: 220 * q, background: "#ffffff" }} />
        {str(props.subtitle) && (
          <div
            style={{
              marginTop: 34,
              fontFamily: FONT,
              fontWeight: 400,
              fontSize: 34,
              lineHeight: 1.6,
              color: "rgba(255,255,255,0.88)",
              opacity: q,
            }}
          >
            {str(props.subtitle)}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};

// ---------- 2. 目次 ----------
const Agenda: React.FC<PartProps> = ({ props, timing }) => {
  const items = strs(props.items);
  return (
    <>
      <Heading text={str(props.heading)} />
      <div
        style={{
          position: "absolute",
          left: FRAME.padX,
          right: FRAME.padX,
          top: FRAME.contentTop + 20,
          display: "flex",
          flexDirection: "column",
          gap: 22,
        }}
      >
        {items.map((t, i) => (
          <AgendaRow key={i} i={i} text={t} timing={timing} />
        ))}
      </div>
    </>
  );
};
const AgendaRow: React.FC<{ i: number; text: string; timing: SceneTiming }> = ({
  i,
  text,
  timing,
}) => {
  const p = useAppear(cueOf(timing, i));
  const active = useActive(timing, i);
  return <ItemRow mark={i + 1} text={text} p={p} active={active} size={44} />;
};

// ---------- 3. 箇条書き ----------
const Bullets: React.FC<PartProps> = ({ props, timing }) => {
  const items = strs(props.items);
  const withRule = timing.emphasisAt != null && timing.emphasis.length > 0;
  return (
    <>
      <Heading text={str(props.heading)} label={chapterLabel(props)} />
      <div
        style={{
          position: "absolute",
          left: FRAME.padX,
          right: FRAME.padX,
          top: FRAME.contentTop + 30,
          display: "flex",
          flexDirection: "column",
          gap: withRule ? 16 : 24,
        }}
      >
        {items.map((t, i) => (
          <BulletRow key={i} i={i} text={t} timing={timing} small={withRule} />
        ))}
      </div>
      <Rules timing={timing} />
    </>
  );
};
const BulletRow: React.FC<{ i: number; text: string; timing: SceneTiming; small: boolean }> = ({
  i,
  text,
  timing,
  small,
}) => {
  const p = useAppear(cueOf(timing, i));
  const active = useActive(timing, i);
  return <ItemRow mark={i + 1} text={text} p={p} active={active} size={small ? 36 : 40} />;
};

const chapterLabel = (props: Record<string, unknown>) =>
  str(props.chapter_label) ? `テーマ ${str(props.chapter_label)}` : undefined;

// ---------- 4. 手順の流れ（箱と矢印） ----------
const Flow: React.FC<PartProps> = ({ props, timing }) => {
  const steps = strs(props.items);
  const n = Math.max(1, steps.length);
  const gap = 90;
  const w = (1920 - FRAME.padX * 2 - gap * (n - 1)) / n;
  const top = FRAME.contentTop + 50;
  const h = 300;
  return (
    <>
      <Heading text={str(props.heading)} label={chapterLabel(props)} />
      {steps.map((t, i) => (
        <FlowStep
          key={i}
          i={i}
          n={n}
          text={t}
          timing={timing}
          x={FRAME.padX + i * (w + gap)}
          y={top}
          w={w}
          h={h}
          gap={gap}
        />
      ))}
      <Rules timing={timing} />
    </>
  );
};
const FlowStep: React.FC<{
  i: number;
  n: number;
  text: string;
  timing: SceneTiming;
  x: number;
  y: number;
  w: number;
  h: number;
  gap: number;
}> = ({ i, n, text, timing, x, y, w, h, gap }) => {
  const p = useAppear(cueOf(timing, i));
  const active = useActive(timing, i);
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: x,
          top: y,
          width: w,
          height: h,
          boxSizing: "border-box",
          background: active ? THEME.primarySoft : THEME.surface,
          // 一括の border と1辺だけの指定を混ぜない（途中で border だけが書き換わると、1辺の指定が消える）
          ...sides(`2px solid ${active ? THEME.primary : THEME.border}`, { top: `8px solid ${THEME.primary}` }),
          borderRadius: THEME.radius,
          padding: "26px 30px",
          opacity: p,
          transform: `translateY(${(1 - p) * 14}px)`,
        }}
      >
        <div style={{ fontFamily: FONT, fontWeight: 700, fontSize: 28, color: THEME.primary }}>
          STEP {i + 1}
        </div>
        <div
          style={{
            marginTop: 14,
            fontFamily: FONT,
            fontWeight: active ? 700 : 500,
            fontSize: 36,
            lineHeight: 1.45,
            color: THEME.text,
          }}
        >
          {text}
        </div>
      </div>
      {i < n - 1 && (
        <svg
          style={{ position: "absolute", left: x + w, top: y + h / 2 - 30, opacity: p }}
          width={gap}
          height={60}
        >
          <line x1={14} y1={30} x2={gap - 26} y2={30} stroke={THEME.primary} strokeWidth={5} />
          <polygon points={`${gap - 12},30 ${gap - 30},18 ${gap - 30},42`} fill={THEME.primary} />
        </svg>
      )}
    </>
  );
};

// ---------- 5. 比べる（左右の2列） ----------
const Compare: React.FC<PartProps> = ({ props, timing }) => {
  const L = (props.left ?? {}) as Record<string, unknown>;
  const R = (props.right ?? {}) as Record<string, unknown>;
  return (
    <>
      <Heading text={str(props.heading)} label={chapterLabel(props)} />
      <div
        style={{
          position: "absolute",
          left: FRAME.padX,
          right: FRAME.padX,
          top: FRAME.contentTop + 30,
          display: "flex",
          gap: 48,
        }}
      >
        <CompareColumn
          title={str(L.title)}
          items={strs(L.items)}
          color={THEME.sub}
          at={cueOf(timing, 0)}
        />
        <CompareColumn
          title={str(R.title)}
          items={strs(R.items)}
          color={THEME.primary}
          at={cueOf(timing, 1)}
        />
      </div>
      <Rules timing={timing} />
    </>
  );
};
const CompareColumn: React.FC<{ title: string; items: string[]; color: string; at: number }> = ({
  title,
  items,
  color,
  at,
}) => {
  const p = useAppear(at);
  return (
    <div
      style={{
        flex: 1,
        background: THEME.surface,
        borderTop: `8px solid ${color}`,
        borderRadius: THEME.radius,
        padding: "26px 34px",
        opacity: p,
        transform: `translateY(${(1 - p) * 14}px)`,
      }}
    >
      <div style={{ fontFamily: FONT, fontWeight: 700, fontSize: 40, color }}>{title}</div>
      {items.map((s, i) => (
        <div
          key={i}
          style={{
            marginTop: 16,
            fontFamily: FONT,
            fontWeight: 500,
            fontSize: 34,
            lineHeight: 1.45,
            color: THEME.text,
          }}
        >
          ・{s}
        </div>
      ))}
    </div>
  );
};

// ---------- 6. まとめ ----------
const Summary: React.FC<PartProps> = ({ props, timing }) => {
  const items = strs(props.items);
  const rules = timing.emphasis;
  return (
    <>
      <Heading text={str(props.heading)} />
      <div
        style={{
          position: "absolute",
          left: FRAME.padX,
          right: FRAME.padX,
          top: FRAME.contentTop + 20,
          display: "flex",
          flexDirection: "column",
          gap: rules.length ? 14 : 22,
        }}
      >
        {items.map((t, i) => (
          <SummaryRow key={i} i={i} text={t} timing={timing} />
        ))}
      </div>
      <Rules timing={timing} />
    </>
  );
};
const SummaryRow: React.FC<{ i: number; text: string; timing: SceneTiming }> = ({
  i,
  text,
  timing,
}) => {
  const p = useAppear(cueOf(timing, i));
  const active = useActive(timing, i);
  const check = (
    <svg width={30} height={30} viewBox="0 0 30 30">
      <polyline
        points="6,16 12,22 24,8"
        fill="none"
        stroke={active ? "#ffffff" : THEME.primary}
        strokeWidth={4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
  return (
    <ItemRow
      mark={check}
      text={text}
      p={p}
      active={active}
      size={timing.emphasis.length ? 36 : 42}
    />
  );
};

// ---------- 7. 確認テストへの案内 ----------
const Cta: React.FC<PartProps> = ({ props }) => {
  const p = useAppear(4, 14);
  const q = useAppear(20, 14);
  return (
    <div
      style={{
        position: "absolute",
        left: FRAME.padX,
        right: FRAME.padX,
        top: 0,
        height: FRAME.contentBottom,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 44,
      }}
    >
      <div
        style={{ fontFamily: FONT, fontWeight: 700, fontSize: 64, color: THEME.text, opacity: p }}
      >
        {str(props.heading)}
      </div>
      <div
        style={{
          background: THEME.primary,
          color: "#ffffff",
          borderRadius: THEME.radius,
          padding: "30px 80px",
          fontFamily: FONT,
          fontWeight: 700,
          fontSize: 52,
          opacity: q,
          transform: `translateY(${(1 - q) * 14}px)`,
          display: "flex",
          alignItems: "center",
          gap: 28,
        }}
      >
        {str(props.label)}
        <svg width={44} height={44} viewBox="0 0 44 44">
          <polyline
            points="14,8 30,22 14,36"
            fill="none"
            stroke="#ffffff"
            strokeWidth={6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      {str(props.note) && (
        <div
          style={{ fontFamily: FONT, fontWeight: 400, fontSize: 34, color: THEME.sub, opacity: q }}
        >
          {str(props.note)}
        </div>
      )}
    </div>
  );
};

// ---------- 8. クレジット ----------
const Credits: React.FC<PartProps> = ({ props, timing }) => {
  const p = useAppear(4, 18);
  const rows: [string, string][] = [["教材", str(props.title)]];
  if (timing.credit) rows.push(["ナレーション", timing.credit]);
  // 出典（本線の public_sources。「〜を基に作成」の形）。多いときは文字を小さくする
  const sources = strs(props.sources);
  const small = sources.length > 4;
  return (
    <AbsoluteFill
      style={{
        background: THEME.primary,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        opacity: p,
      }}
    >
      <div style={{ display: "grid", gridTemplateColumns: "auto auto", columnGap: 60, rowGap: 30 }}>
        {rows.map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}>
            <div
              style={{
                fontFamily: FONT,
                fontWeight: 500,
                fontSize: 34,
                color: "rgba(255,255,255,0.7)",
                textAlign: "right",
              }}
            >
              {k}
            </div>
            <div style={{ fontFamily: FONT, fontWeight: 700, fontSize: 40, color: "#ffffff" }}>
              {v}
            </div>
          </div>
        ))}
      </div>
      {sources.length > 0 && (
        <div style={{ marginTop: 64, maxWidth: 1600, textAlign: "center" }}>
          <div style={{ fontFamily: FONT, fontWeight: 500, fontSize: 30, color: "rgba(255,255,255,0.7)", marginBottom: 18 }}>
            出典
          </div>
          {sources.map((s, i) => (
            <div
              key={i}
              style={{
                fontFamily: FONT,
                fontWeight: 400,
                fontSize: small ? 22 : 26,
                lineHeight: 1.5,
                color: "rgba(255,255,255,0.9)",
                overflowWrap: "anywhere",
              }}
            >
              {s}
            </div>
          ))}
        </div>
      )}
    </AbsoluteFill>
  );
};

// ---------- 9. 図解つき（左に箇条書き、右に図。V05） ----------
// 図の中に箇条書きと同じ説明がある図（FULL_VISUALS）は、箇条書きを出さずに図を全幅で出す。
// 箇条書きを読むナレーションの区切り（cue）は、図の中の強調（番号の枠など）を順に出すのに使う
const Visual: React.FC<PartProps> = ({ props, timing }) => {
  const items = strs(props.items);
  const Fig = VISUALS[str(props.visual)];
  if (!Fig) throw new Error(`未登録の図解: ${str(props.visual)}`);
  const withRule = timing.emphasisAt != null && timing.emphasis.length > 0;
  const frame = useCurrentFrame();
  const full = FULL_VISUALS.has(str(props.visual));
  // 当社ルールを出すときは、図を薄くして下に重ねる
  const dim = withRule
    ? interpolate(frame, [timing.emphasisAt!, timing.emphasisAt! + 12], [1, 0.25], clamp)
    : 1;
  return (
    <>
      <Heading text={str(props.heading)} label={chapterLabel(props)} />
      {!full && (
        <div
          style={{
            position: "absolute",
            left: FRAME.padX,
            width: 1920 - FRAME.padX * 2 - VW - 40,
            top: FRAME.contentTop + 20,
            display: "flex",
            flexDirection: "column",
            gap: 16,
          }}
        >
          {items.map((t, i) => (
            <VisualRow key={i} i={i} text={t} timing={timing} />
          ))}
        </div>
      )}
      <div
        style={{
          position: "absolute",
          right: FRAME.padX,
          top: FRAME.contentTop + 10,
          width: full ? FULL_W : VW,
          height: VH,
          opacity: dim,
        }}
      >
        <Fig t={timing} labels={items} w={full ? FULL_W : VW} />
      </div>
      <Rules timing={timing} />
    </>
  );
};
const VisualRow: React.FC<{ i: number; text: string; timing: SceneTiming }> = ({
  i,
  text,
  timing,
}) => {
  const p = useAppear(cueOf(timing, i));
  const active = useActive(timing, i);
  return <ItemRow mark={i + 1} text={text} p={p} active={active} size={30} />;
};

// ---------- 登録表 ----------
export const SLIDE_PARTS: Record<SlideLayout, React.FC<PartProps>> = {
  title: Title,
  agenda: Agenda,
  bullets: Bullets,
  flow: Flow,
  compare: Compare,
  summary: Summary,
  cta: Cta,
  credits: Credits,
  visual: Visual,
};

/** 全面の色を持つ場面（表紙・クレジット）。下の帯や字幕の見せ方を変える */
export const FULL_BLEED: ReadonlySet<SlideLayout> = new Set(["title", "credits"]);
