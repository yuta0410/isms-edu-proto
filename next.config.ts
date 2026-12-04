import path from "node:path";
import type { NextConfig } from "next";

// 親フォルダ（Desktop\仕事）にも package-lock.json があるため、Next.js が
// ルートを誤認する。ルートを明示しないと、フォルダ名の日本語がチャンク名に
// 入り Turbopack が内部エラーで止まる。
const projectRoot = path.resolve(__dirname);

const nextConfig: NextConfig = {
  turbopack: { root: projectRoot },
  outputFileTracingRoot: projectRoot,
};

export default nextConfig;
