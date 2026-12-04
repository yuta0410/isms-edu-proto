// 研修動画のテーマ（企業研修向け・落ち着いた配色・角丸は小さめ）
// ブランド色は本線の T17（デザイントークンの見直し）で決まる予定。決まったら BRAND の値だけを差し替える
import { loadFont } from "@remotion/google-fonts/NotoSansJP";

// Noto Sans JP（SIL Open Font License 1.1。licenses/noto-sans-jp.md）
const { fontFamily } = loadFont("normal", {
  weights: ["400", "500", "700"],
  ignoreTooManyRequestsWarning: true,
});
export const FONT = fontFamily;

/** ブランド色（落ち着いた紺）。T17 で決まった色に合わせて差し替える */
export const BRAND = {
  primary: "#1f3a5f",
  primaryDark: "#152a46",
  primarySoft: "#e8eef6",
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
  /** 自社規定（当社ルール）の強調だけに使う色 */
  rule: "#a3541c",
  ruleSoft: "#fbf1e8",
  /** 完了・確認のしるし */
  ok: "#2f6f4f",
  captionBg: "rgba(18, 30, 48, 0.9)",
  radius: 6,
};

/** 1920×1080 の画面の割り付け（字幕の帯と下の帯を避ける） */
export const FRAME = {
  padX: 120,
  headerTop: 64,
  contentTop: 210,
  /** 内容はここまで（下は字幕） */
  contentBottom: 860,
  captionTop: 884,
  footerH: 40,
};
