import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 動画教材は独立した Remotion プロジェクト（別の lint / 型チェック設定を持つ）
    "video/**",
    // 操作マニュアル動画（manual/。録画・書き出しの道具。型の確認は manual/tsconfig.json）
    "manual/**",
  ]),
]);

export default eslintConfig;
