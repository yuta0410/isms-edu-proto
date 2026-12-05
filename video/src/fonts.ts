// 書き出し（Remotion Studio・render）と部品の確認用ページで使う文字の読み込み
// Noto Sans JP（SIL Open Font License 1.1。licenses/noto-sans-jp.md）を Google Fonts から読み込み、theme.ts の FONT にする。
// 本線（Next.js）のプレビューはここを使わず、アプリの中に置いたフォント（next/font）を setVideoFont で渡す
import { loadFont } from "@remotion/google-fonts/NotoSansJP";
import { setVideoFont } from "./theme.ts";

export const loadVideoFonts = () => {
  const { fontFamily } = loadFont("normal", {
    weights: ["400", "500", "700"],
    ignoreTooManyRequestsWarning: true,
  });
  setVideoFont(fontFamily);
};
