// セキュリティ教育向けの図解部品（V05）。React・SVG・CSS だけで描く（Three.js は使わない）
// - 図はスライドの右側（幅 VW × 高さ VH）に置く。左側には箇条書きが並ぶ（Slides.tsx の Visual レイアウト）
// - 図の中に箇条書きと同じ説明を持つ図（FULL_VISUALS）は、左の箇条書きを外し、内容の幅いっぱい（FULL_W）に大きく出す
// - 図の中の強調は、箇条書きの i 番目を読む区切り（cue）に合わせて順に出す
// - 画面に出すドメイン・アドレスは、実在しない例示用のもの（example.com など）だけを使う
import type React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { FONT, FRAME, THEME, alpha, sides } from "../theme.ts";

export const VW = 940;
/** 図の高さ：内容の下端（FRAME.contentBottom）までに収め、字幕の帯との間をあける */
export const VH = 590;
/** 左の箇条書きを外したときの図の幅（内容の幅いっぱい） */
export const FULL_W = 1920 - FRAME.padX * 2;

/** 図の部品が受け取るもの。w は図の幅（VW か FULL_W） */
export type VisualProps = { t: VisualTiming; labels?: string[]; w: number };

/** 図の部品が受け取る時間の情報（Slides.tsx の SceneTiming の一部） */
export type VisualTiming = {
  cues: (number | null)[];
  active: ([number, number] | null)[];
};

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

const useStep = (t: VisualTiming, i: number, len = 12) => {
  const frame = useCurrentFrame();
  const at = t.cues[i] ?? 10 + i * 8;
  return interpolate(frame, [at, at + len], [0, 1], {
    ...clamp,
    easing: (x) => 1 - Math.pow(1 - x, 3),
  });
};

const useOn = (t: VisualTiming, i: number) => {
  const frame = useCurrentFrame();
  const r = t.active[i];
  return !!r && frame >= r[0] && frame < r[1];
};

const Txt: React.FC<{
  size: number;
  weight?: number;
  color?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}> = ({ size, weight = 500, color = THEME.text, style, children }) => (
  <div
    style={{
      fontFamily: FONT,
      fontSize: size,
      fontWeight: weight,
      color,
      lineHeight: 1.4,
      ...style,
    }}
  >
    {children}
  </div>
);

// ---------- 1. 不審メールの見本画面 ----------
/**
 * 文中の強調（枠と番号）。番号は右端の説明の番号と対応させる
 * 番号の丸は枠の外側（右）に置き、枠の中の文字にかからないようにする（強調する語の右には文字がない並びにしている）
 */
const Hl: React.FC<{
  n: number;
  p: number;
  on: boolean;
  badge?: boolean;
  children: React.ReactNode;
}> = ({ n, p, on, badge = true, children }) => (
  <span
    style={{
      position: "relative",
      // 枠の内側に余白：文字の上下左右に約7px（内側の余白4px＋枠までの間隔3px）
      display: "inline-block",
      lineHeight: 1.15,
      padding: "4px 6px",
      // 枠（太さ3px＋間隔3px）が上下の行や前の文字に重ならないよう外側にも余白を取る
      margin: "8px 0 8px 8px",
      outline: `3px solid ${alpha(THEME.rule, p)}`,
      outlineOffset: 3,
      borderRadius: 2,
      background: on ? alpha(THEME.rule, 0.12) : "transparent",
    }}
  >
    {children}
    {badge && (
      <span
        style={{
          position: "absolute",
          left: "100%",
          marginLeft: 20,
          top: "50%",
          transform: "translateY(-50%)",
          width: 34,
          height: 34,
          borderRadius: 17,
          background: THEME.rule,
          color: "#ffffff",
          fontFamily: FONT,
          fontSize: 22,
          fontWeight: 700,
          lineHeight: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          opacity: p,
        }}
      >
        {n}
      </span>
    )}
  </span>
);

/**
 * 不審メールの見本。左にメール、右に見分けるポイントの説明（番号で対応）
 * 説明を図の中に持つので、スライドの箇条書きは外して全幅（FULL_W）で出す（FULL_VISUALS）
 */
export const PhishingMail: React.FC<VisualProps> = ({ t, w }) => {
  const p = [useStep(t, 0), useStep(t, 1), useStep(t, 2)];
  const on = [useOn(t, 0), useOn(t, 1), useOn(t, 2)];
  const wide = w > VW;
  const mailW = wide ? 1040 : 610;
  const fs = wide ? 27 : 23;
  const row = (label: string, value: React.ReactNode) => (
    <div
      style={{
        display: "flex",
        gap: 16,
        padding: wide ? "6px 0" : "12px 0",
        borderBottom: `1px solid ${THEME.border}`,
      }}
    >
      <Txt size={fs - 2} color={THEME.muted} style={{ width: wide ? 90 : 78, flex: "0 0 auto" }}>
        {label}
      </Txt>
      <Txt size={fs}>{value}</Txt>
    </div>
  );
  const notes = [
    { title: "差出人のドメイン", body: ["正規は example.com。", "1文字だけ違う（examp1e）"] },
    { title: "急がせる表現", body: ["「至急」「本日停止」で", "考える時間を奪う"] },
    { title: "リンク先・添付", body: ["URLの本当の行き先と", "拡張子（.exe）を確認"] },
  ];
  return (
    <div style={{ position: "relative", width: w, height: VH }}>
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: mailW,
          height: VH - 10,
          background: "#ffffff",
          border: `2px solid ${THEME.border}`,
          borderRadius: 6,
          overflow: "hidden",
          boxShadow: "0 10px 30px rgba(20,35,60,0.12)",
        }}
      >
        <div
          style={{
            height: 44,
            background: THEME.surface,
            borderBottom: `1px solid ${THEME.border}`,
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "0 18px",
          }}
        >
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              style={{ width: 13, height: 13, borderRadius: 7, background: THEME.border }}
            />
          ))}
          <Txt size={20} color={THEME.muted} style={{ marginLeft: 10 }}>
            受信メール（見本）
          </Txt>
        </div>
        <div style={{ padding: "6px 30px" }}>
          {row(
            "差出人",
            <>
              {/* 下の ① の枠と重ならないよう、行の間隔を広げる */}
              <div style={{ marginBottom: 6 }}>情報システム部</div>
              <Hl n={1} p={p[0]} on={on[0]}>
                it-support@examp1e.com
              </Hl>
            </>,
          )}
          {row(
            "件名",
            <Hl n={2} p={p[1]} on={on[1]}>
              【至急】アカウントが本日停止されます
            </Hl>,
          )}
          <div style={{ paddingTop: wide ? 8 : 16 }}>
            <Txt size={fs}>不正なログインを検知しました。</Txt>
            <Txt size={fs}>下記から本人確認を行ってください。</Txt>
            <Txt size={fs} style={{ marginTop: wide ? 2 : 8 }}>
              <Hl n={2} p={p[1]} on={on[1]}>
                確認がない場合、本日17時に停止します。
              </Hl>
            </Txt>
            <div
              style={{
                marginTop: wide ? 6 : 20,
                display: "inline-block",
                background: THEME.primary,
                color: "#ffffff",
                fontFamily: FONT,
                fontSize: fs - 1,
                fontWeight: 700,
                padding: "8px 24px",
                borderRadius: 4,
              }}
            >
              本人確認はこちら
            </div>
            <Txt size={fs - 3} color={THEME.sub} style={{ marginTop: wide ? 4 : 12 }}>
              <Hl n={3} p={p[2]} on={on[2]}>
                https://examp1e.com.login-check.example/
              </Hl>
            </Txt>
            <div style={{ marginTop: wide ? 0 : 20, display: "flex", alignItems: "center", gap: 10 }}>
              <svg width={24} height={28} viewBox="0 0 26 30">
                <path
                  d="M3 2 H17 L23 8 V28 H3 Z"
                  fill="none"
                  stroke={THEME.sub}
                  strokeWidth={2.5}
                />
              </svg>
              <Txt size={fs - 1}>
                添付：
                <Hl n={3} p={p[2]} on={on[2]}>
                  請求書.pdf.exe
                </Hl>
              </Txt>
            </div>
          </div>
        </div>
      </div>
      {/* 右：見分けるポイントの説明（メールの中の番号と対応） */}
      <div
        style={{
          position: "absolute",
          left: mailW + (wide ? 44 : 30),
          right: 0,
          top: 0,
          display: "flex",
          flexDirection: "column",
          gap: wide ? 22 : 18,
        }}
      >
        {wide && (
          <Txt size={26} weight={700} color={THEME.sub}>
            見分けるポイント
          </Txt>
        )}
        {notes.map((n, i) => (
          <div
            key={i}
            style={{
              display: "flex",
              gap: 16,
              borderLeft: `6px solid ${THEME.rule}`,
              background: on[i] ? THEME.ruleSoft : THEME.surface,
              borderRadius: 4,
              padding: wide ? "18px 22px" : "14px 18px",
              opacity: p[i],
              transform: `translateY(${(1 - p[i]) * 10}px)`,
            }}
          >
            <div
              style={{
                flex: "0 0 auto",
                width: 38,
                height: 38,
                borderRadius: 19,
                background: THEME.rule,
                color: "#ffffff",
                fontFamily: FONT,
                fontSize: 24,
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {i + 1}
            </div>
            <div>
              <Txt size={wide ? 30 : 24} weight={700} color={THEME.rule}>
                {n.title}
              </Txt>
              <Txt size={wide ? 25 : 21} color={THEME.text} style={{ marginTop: 4 }}>
                {n.body.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </Txt>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

// ---------- 2. パスワードの強さの比較 ----------
export const PasswordStrength: React.FC<VisualProps> = ({ t }) => {
  const frame = useCurrentFrame();
  const p0 = useStep(t, 0, 20);
  const p1 = useStep(t, 1);
  const p2 = useStep(t, 2);
  const rows = [
    {
      pw: "taro1234",
      note: "8文字・推測しやすい",
      level: 0.18,
      label: "弱い",
      color: THEME.danger,
    },
    { pw: "Tr0ub!e8", note: "8文字・記号入り", level: 0.45, label: "やや弱い", color: THEME.rule },
    {
      pw: "blue-apple-morning-train",
      note: "24文字のパスフレーズ",
      level: 0.95,
      label: "強い",
      color: THEME.ok,
    },
  ];
  const services = ["メール", "クラウド", "社内システム"];
  return (
    <div style={{ position: "relative", width: VW, height: VH }}>
      <Txt size={26} weight={700} color={THEME.sub}>
        長さで強さが大きく変わる（イメージ）
      </Txt>
      {rows.map((r, i) => (
        <div key={i} style={{ marginTop: 18, opacity: p0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <Txt size={28} weight={700} style={{ fontFamily: `ui-monospace, Consolas, ${FONT}` }}>
              {r.pw}
            </Txt>
            <Txt size={22} color={THEME.muted}>
              {r.note}
            </Txt>
          </div>
          <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 16 }}>
            <div
              style={{
                flex: 1,
                height: 18,
                background: THEME.surface,
                border: `1px solid ${THEME.border}`,
                borderRadius: 3,
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: `${r.level * 100 * interpolate(frame - (t.cues[0] ?? 0) - i * 8, [0, 24], [0, 1], clamp)}%`,
                  background: r.color,
                  borderRadius: 3,
                }}
              />
            </div>
            <Txt size={24} weight={700} color={r.color} style={{ width: 110 }}>
              {r.label}
            </Txt>
          </div>
        </div>
      ))}
      {/* サービスごとに別のパスワード → マネージャーで管理 */}
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 200 }}>
        <div style={{ display: "flex", gap: 20, opacity: p1 }}>
          {services.map((s, i) => (
            <div
              key={s}
              style={{
                flex: 1,
                border: `2px solid ${THEME.border}`,
                borderRadius: 4,
                padding: "12px 16px",
                background: "#ffffff",
              }}
            >
              <Txt size={24} weight={700}>
                {s}
              </Txt>
              <Txt
                size={20}
                color={THEME.muted}
                style={{ fontFamily: "ui-monospace, Consolas, monospace" }}
              >
                {["k9#vT…", "Qm2!xr…", "zW7&pa…"][i]}
              </Txt>
            </div>
          ))}
        </div>
        <svg width={VW} height={36} style={{ opacity: p2 }}>
          {[1, 3, 5].map((k) => (
            <line
              key={k}
              x1={(VW * k) / 6}
              y1={0}
              x2={VW / 2}
              y2={36}
              stroke={THEME.primary}
              strokeWidth={3}
            />
          ))}
        </svg>
        <div
          style={{
            margin: "0 auto",
            width: 460,
            textAlign: "center",
            background: THEME.primary,
            borderRadius: 4,
            padding: "12px 0",
            opacity: p2,
          }}
        >
          <Txt size={26} weight={700} color="#ffffff">
            パスワードマネージャーで生成・保管
          </Txt>
        </div>
      </div>
    </div>
  );
};

// ---------- 3. 多要素認証の流れ ----------
const Node: React.FC<{ title: string; sub: string; p: number; on?: boolean; tone?: string }> = ({
  title,
  sub,
  p,
  on,
  tone = THEME.primary,
}) => (
  <div
    style={{
      width: 250,
      height: 120,
      boxSizing: "border-box",
      ...sides(`2px solid ${tone}`, { top: `6px solid ${tone}` }),
      borderRadius: 4,
      background: on ? THEME.primarySoft : "#ffffff",
      padding: "12px 16px",
      opacity: p,
      transform: `translateY(${(1 - p) * 10}px)`,
    }}
  >
    <Txt size={26} weight={700}>
      {title}
    </Txt>
    <Txt size={20} color={THEME.sub}>
      {sub}
    </Txt>
  </div>
);
const Arrow: React.FC<{ p: number; blocked?: boolean }> = ({ p, blocked }) => (
  <svg width={95} height={120} style={{ opacity: p }}>
    <line
      x1={8}
      y1={60}
      x2={72}
      y2={60}
      stroke={blocked ? THEME.rule : THEME.primary}
      strokeWidth={4}
      strokeDasharray={blocked ? "8 6" : undefined}
    />
    {!blocked && <polygon points="86,60 70,50 70,70" fill={THEME.primary} />}
    {blocked && (
      <g stroke={THEME.rule} strokeWidth={6} strokeLinecap="round">
        <line x1={66} y1={44} x2={90} y2={76} />
        <line x1={90} y1={44} x2={66} y2={76} />
      </g>
    )}
  </svg>
);
export const MfaFlow: React.FC<VisualProps> = ({ t }) => {
  const p0 = useStep(t, 0);
  const p1 = useStep(t, 1);
  const p2 = useStep(t, 2);
  const on0 = useOn(t, 0);
  return (
    <div style={{ position: "relative", width: VW, height: VH }}>
      <Txt size={24} weight={700} color={THEME.sub}>
        本人のログイン
      </Txt>
      <div style={{ display: "flex", alignItems: "center", marginTop: 10 }}>
        <Node title="パスワード" sub="知識：知っているもの" p={p0} on={on0} />
        <Arrow p={p0} />
        <Node title="スマホで承認" sub="所持：持っているもの" p={p0} on={on0} />
        <Arrow p={p0} />
        <Node title="ログイン" sub="2つそろって成功" p={p0} tone={THEME.ok} />
      </div>
      <Txt size={24} weight={700} color={THEME.rule} style={{ marginTop: 34, opacity: p1 }}>
        パスワードが漏れた場合（攻撃者）
      </Txt>
      <div style={{ display: "flex", alignItems: "center", marginTop: 10, opacity: p1 }}>
        <Node title="盗んだパスワード" sub="知識だけ" p={p1} tone={THEME.rule} />
        <Arrow p={p1} />
        <Node title="スマホがない" sub="所持の要素がない" p={p1} tone={THEME.rule} />
        <Arrow p={p1} blocked />
        <Node title="ログインできない" sub="被害を防げる" p={p1} tone={THEME.rule} />
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          display: "flex",
          gap: 14,
          alignItems: "center",
          opacity: p2,
        }}
      >
        <Txt size={24} weight={700} color={THEME.sub}>
          優先して設定：
        </Txt>
        {["メール", "クラウドストレージ", "管理者アカウント"].map((s) => (
          <div
            key={s}
            style={{ border: `2px solid ${THEME.primary}`, borderRadius: 4, padding: "6px 16px" }}
          >
            <Txt size={24} weight={700} color={THEME.primary}>
              {s}
            </Txt>
          </div>
        ))}
      </div>
    </div>
  );
};

// ---------- 4. 情報漏えいの経路図 ----------
/** 情報漏えいの経路。経路の名前と例を図の中に持つので、箇条書きは外して全幅で出す（FULL_VISUALS） */
export const LeakRoutes: React.FC<VisualProps> = ({ t, labels, w }) => {
  const frame = useCurrentFrame();
  const names = labels?.length ? labels : ["外部からの攻撃", "内部要因", "委託先"];
  const p = [useStep(t, 0), useStep(t, 1), useStep(t, 2)];
  const on = [useOn(t, 0), useOn(t, 1), useOn(t, 2)];
  const wide = w > VW;
  const bw = wide ? 560 : 300;
  const bh = wide ? 140 : 120;
  const cx = w / 2;
  const cy = 285;
  const pos = [
    { x: bw / 2 + (wide ? 20 : 0), y: 76 },
    { x: w - bw / 2 - (wide ? 20 : 0), y: 76 },
    { x: cx, y: VH - bh / 2 - 2 },
  ];
  const short = (s: string) => s.replace(/[（(].*$/, "").replace(/・.*$/, "");
  const examples = wide
    ? [
        ["不正アクセス", "フィッシング", "マルウェア"],
        ["メール誤送信", "端末の置き忘れ", "権限管理の不備"],
        ["再委託先", "サプライチェーン経由"],
      ]
    : [
        ["不正アクセス", "フィッシング"],
        ["誤送信", "置き忘れ"],
        ["再委託", "管理の不備"],
      ];
  return (
    <svg width={w} height={VH}>
      {pos.map((q, i) => (
        <line
          key={i}
          x1={q.x}
          y1={q.y}
          x2={cx}
          y2={cy}
          stroke={on[i] ? THEME.rule : THEME.border}
          strokeWidth={on[i] ? 5 : 4}
          strokeDasharray="12 8"
          strokeDashoffset={on[i] ? -frame * 1.2 : 0}
          opacity={p[i]}
        />
      ))}
      <circle cx={cx} cy={cy} r={110} fill={THEME.primary} />
      <text
        x={cx}
        y={cy - 6}
        textAnchor="middle"
        fontFamily={FONT}
        fontWeight={700}
        fontSize={34}
        fill="#ffffff"
      >
        個人情報
      </text>
      <text
        x={cx}
        y={cy + 32}
        textAnchor="middle"
        fontFamily={FONT}
        fontSize={22}
        fill="rgba(255,255,255,0.8)"
      >
        守るべき情報資産
      </text>
      {pos.map((q, i) => (
        <g key={i} opacity={p[i]} transform={`translate(${q.x - bw / 2}, ${q.y - bh / 2})`}>
          <rect
            width={bw}
            height={bh}
            rx={4}
            fill={on[i] ? THEME.ruleSoft : "#ffffff"}
            stroke={on[i] ? THEME.rule : THEME.sub}
            strokeWidth={2.5}
          />
          <text
            x={bw / 2}
            y={wide ? 56 : 48}
            textAnchor="middle"
            fontFamily={FONT}
            fontWeight={700}
            fontSize={wide ? 32 : 28}
            fill={THEME.text}
          >
            {short(names[i] ?? "")}
          </text>
          <text
            x={bw / 2}
            y={wide ? 102 : 88}
            textAnchor="middle"
            fontFamily={FONT}
            fontSize={wide ? 22 : 20}
            fill={THEME.sub}
          >
            {examples[i].join("・")}
          </text>
        </g>
      ))}
    </svg>
  );
};

// ---------- 5. インシデント報告の流れ ----------
const IconUnplug = () => (
  <svg
    width={70}
    height={70}
    viewBox="0 0 70 70"
    fill="none"
    stroke={THEME.primary}
    strokeWidth={4}
    strokeLinecap="round"
  >
    <rect x={6} y={10} width={40} height={28} rx={3} />
    <line x1={26} y1={38} x2={26} y2={48} />
    <line x1={16} y1={48} x2={36} y2={48} />
    <path d="M46 26 H54" />
    <path d="M60 18 L66 34" stroke={THEME.rule} />
    <path d="M58 52 h10 M63 47 v10" stroke={THEME.rule} transform="rotate(45 63 52)" />
  </svg>
);
const IconReport = () => (
  <svg
    width={70}
    height={70}
    viewBox="0 0 70 70"
    fill="none"
    stroke={THEME.primary}
    strokeWidth={4}
    strokeLinejoin="round"
  >
    <circle cx={20} cy={22} r={9} />
    <path d="M6 54 C6 40 34 40 34 54" />
    <path d="M40 10 H66 V32 H52 L44 40 V32 H40 Z" />
  </svg>
);
const IconClock = () => (
  <svg
    width={70}
    height={70}
    viewBox="0 0 70 70"
    fill="none"
    stroke={THEME.primary}
    strokeWidth={4}
    strokeLinecap="round"
  >
    <circle cx={35} cy={35} r={26} />
    <path d="M35 20 V35 L46 42" />
  </svg>
);
/** インシデント報告の流れ。手順の説明を図の中に持つので、箇条書きは外して全幅で出す（FULL_VISUALS） */
export const IncidentReport: React.FC<VisualProps> = ({ t, w }) => {
  const steps = [
    { icon: <IconUnplug />, title: "ネットワークから切断", sub: "LANケーブルを抜く／Wi-Fiを切る" },
    { icon: <IconReport />, title: "すぐに報告", sub: "情報システム部門へ。自分で直さない" },
    { icon: <IconClock />, title: "隠さない・急ぐ", sub: "早い初動が被害を小さくする" },
  ];
  return (
    <div
      style={{
        width: w,
        height: VH,
        display: "flex",
        flexDirection: "column",
        gap: 22,
        justifyContent: "center",
      }}
    >
      {steps.map((s, i) => (
        <IncidentStep key={i} i={i} t={t} {...s} wide={w > VW} last={i === steps.length - 1} />
      ))}
    </div>
  );
};
const IncidentStep: React.FC<{
  i: number;
  t: VisualTiming;
  icon: React.ReactNode;
  title: string;
  sub: string;
  wide: boolean;
  last: boolean;
}> = ({ i, t, icon, title, sub, wide }) => {
  const p = useStep(t, i);
  const on = useOn(t, i);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: wide ? 34 : 26,
        padding: wide ? "26px 40px" : "20px 28px",
        // 一括の border と1辺だけの指定を混ぜない（途中で border だけが書き換わると、左の太い線が消える）
        ...sides(`2px solid ${on ? THEME.primary : THEME.border}`, { left: `8px solid ${THEME.primary}` }),
        borderRadius: 4,
        background: on ? THEME.primarySoft : "#ffffff",
        opacity: p,
        transform: `translateX(${(1 - p) * 20}px)`,
      }}
    >
      <Txt size={30} weight={700} color={THEME.primary} style={{ width: 40 }}>
        {i + 1}
      </Txt>
      {icon}
      <div>
        <Txt size={wide ? 38 : 32} weight={700}>
          {title}
        </Txt>
        <Txt size={wide ? 28 : 24} color={THEME.sub}>
          {sub}
        </Txt>
      </div>
    </div>
  );
};

/** 図の登録表（台本の visual の値 → 部品） */
export const VISUALS: Record<string, React.FC<VisualProps>> = {
  phishing_mail: PhishingMail,
  password_strength: PasswordStrength,
  mfa_flow: MfaFlow,
  leak_routes: LeakRoutes,
  incident_report: IncidentReport,
};

/**
 * 図の中に、スライドの箇条書きと同じ説明を持つ図。左の箇条書きを外し、全幅で大きく出す（重複をなくすため）
 * - phishing_mail：右端の「見分けるポイント」の説明と同じ
 * - incident_report：手順の3段（切断・報告・隠さない）と同じ
 * - leak_routes：経路の名前と例（外部・内部・委託先）と同じ
 * password_strength・mfa_flow は、箇条書きにない比較・流れを図で補うので、箇条書きと並べる
 */
export const FULL_VISUALS: ReadonlySet<string> = new Set([
  "phishing_mail",
  "incident_report",
  "leak_routes",
]);
