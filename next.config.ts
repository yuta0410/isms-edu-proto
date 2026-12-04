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
