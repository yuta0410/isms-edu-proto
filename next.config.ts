import path from "node:path";
import type { NextConfig } from "next";

// 親フォルダ（Desktop\仕事）にも package-lock.json があるため、Next.js が
// ルートを誤認する。ルートを明示しないと、フォルダ名の日本語がチャンク名に
// 入り Turbopack が内部エラーで止まる。
const projectRoot = path.resolve(__dirname);

/**
 * すべての画面に付けるセキュリティ用のヘッダー（T23）
 * - 他のサイトの枠（iframe）の中に表示させない（クリックを横取りする攻撃を防ぐ）
 * - 受講リンク・検証URLには推測できない文字列が入るため、別のサイトへ移るときに URL を渡さない
 */
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // 操作マニュアル動画の録画用のビルドの印（manual/lib/server.mjs だけが 1 にしてビルドする）。
  // 未設定のままだと Next.js は値を埋め込まず、サーバー側で実行時の環境変数を読むため、
  // 本番で後から設定されても録画用の分岐（メールの取り込み・見本の提案）が動かないよう、必ずビルド時の値で固定する
  env: {
    NEXT_PUBLIC_MANUAL_RECORDING: process.env.NEXT_PUBLIC_MANUAL_RECORDING === "1" ? "1" : "0",
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  turbopack: { root: projectRoot },
  outputFileTracingRoot: projectRoot,
  // 証跡 PDF（T15）：pdfkit は同梱せず Node の require で読む（自分のデータファイルを読むため）
  serverExternalPackages: ["pdfkit"],
  // 日本語フォント（BIZ UDゴシック）と pdfkit のデータを、PDF を作る関数に同梱する
  outputFileTracingIncludes: {
    "/api/evidence": ["./assets/fonts/*.ttf", "./node_modules/pdfkit/js/data/**"],
    "/api/evidence/*": ["./assets/fonts/*.ttf", "./node_modules/pdfkit/js/data/**"],
  },
};

export default nextConfig;
