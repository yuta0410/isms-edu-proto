import path from "node:path";
import type { NextConfig } from "next";

// 親フォルダ（Desktop\仕事）にも package-lock.json があるため、Next.js が
// ルートを誤認する。ルートを明示しないと、フォルダ名の日本語がチャンク名に
// 入り Turbopack が内部エラーで止まる。
const projectRoot = path.resolve(__dirname);

const nextConfig: NextConfig = {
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
