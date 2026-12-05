// 研修動画のテーマ（企業研修向け・落ち着いた配色・角丸は小さめ）
// ブランド色は本線の T17（デザイントークンの見直し）で決まる予定。決まったら BRAND の値だけを差し替える

/**
 * 文字（Noto Sans JP。SIL Open Font License 1.1。licenses/noto-sans-jp.md）。
 * ここでは読み込まない（外部への通信をしない）。書き出しでは fonts.ts（Google Fonts）が、
 * 本線のプレビューではアプリの中に置いたフォント（next/font）が setVideoFont で読み込んだ名前を入れる
 */
export let FONT = '"Noto Sans JP", sans-serif';
export const setVideoFont = (family: string) => {
  FONT = family;
};

/** ブランド色（本線 T17 の確定値：紺 #1f4371 ＝ oklch(0.38 0.09 256)）。濃い・薄いは同じ色相で作った補助色 */
export const BRAND = {
  primary: "#1f4371",
  primaryDark: "#173357",
  primarySoft: "#e6edf6",
};

/** 状態色（本線 T17 の確定値）。強調はこの3色とブランド色だけに使う */
export const STATUS = {
  /** 完了 */
  done: "#1f744f",
  /** 注意 */
  caution: "#a46311",
  /** 期限超過（動画では「危険・だめな例」に使う） */
  overdue: "#c22826",
};

/** "#rrggbb" に透明度をつける */
export const alpha = (hex: string, a: number) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

export const THEME = {
  bg: "#ffffff",
  surface: "#f5f7fa",
  border: "#d5dbe3",
  text: "#1c2633",
  sub: "#4a5868",
  muted: "#8a96a5",
  primary: BRAND.primary,
  primaryDark: BRAND.primaryDark,
  primarySoft: BRAND.primarySoft,
  /** 注意の色。自社規定（当社ルール）と、見分けるポイントの強調に使う */
  rule: STATUS.caution,
  ruleSoft: "#fbf3e7",
  /** 完了・確認のしるし */
  ok: STATUS.done,
  /** 危険・だめな例 */
  danger: STATUS.overdue,
  captionBg: "rgba(18, 30, 48, 0.9)",
  radius: 6,
};

/** 1920×1080 の画面の割り付け（字幕の帯と下の帯を避ける） */
export const FRAME = {
  padX: 120,
  headerTop: 64,
  contentTop: 210,
  /** 内容はここまで。下は字幕の帯（captionTop から2行分）なので、図解や当社ルールを置かない */
  contentBottom: 820,
  captionTop: 884,
  footerH: 40,
};

/**
 * 4辺の枠線を1辺ずつ指定する（一部の辺だけ太さや色を変えるとき）。
 * React で一括の border と borderLeft などを混ぜると、border だけが書き換わったときに1辺の指定が消える
 * （書き出しを区間に分けないと表に出る。video/worker で見つかった）
 */
export const sides = (all: string, o: { top?: string; right?: string; bottom?: string; left?: string } = {}) => ({
  borderTop: o.top ?? all,
  borderRight: o.right ?? all,
  borderBottom: o.bottom ?? all,
  borderLeft: o.left ?? all,
});
