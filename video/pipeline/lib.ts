// pipeline 共通の小物（パス・JSON の読み書き・教材の読み込み）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FormatConfig, LayoutOverrides } from "../src/script/buildScript.ts";
import type { SourceCourse, SourcePolicy } from "../src/types.ts";

/** video/ フォルダ */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** 本線のプロジェクト（読むだけ） */
export const APP_ROOT = join(ROOT, "..");

export const readJson = <T>(rel: string): T =>
  JSON.parse(readFileSync(join(ROOT, rel), "utf8")) as T;

export const writeJson = (rel: string, data: unknown) => {
  const p = join(ROOT, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(data, null, 2) + "\n");
};

export const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

export const readFormat = (name = "training") => readJson<FormatConfig>(`formats/${name}.json`);

export const readOverrides = (): LayoutOverrides =>
  existsSync(join(ROOT, "data", "layout-overrides.json"))
    ? readJson<LayoutOverrides>("data/layout-overrides.json")
    : {};

/** 本線の constants/courses.ts を読む（変更はしない）。当面の入力データ */
export const loadCourses = async (): Promise<SourceCourse[]> => {
  const mod = (await import(pathToFileURL(join(APP_ROOT, "constants", "courses.ts")).href)) as {
    COURSES: SourceCourse[];
  };
  return mod.COURSES;
};

/** 本線の constants/local-rules.ts の社内規定（変更はしない） */
export const loadPolicies = async (): Promise<Record<string, SourcePolicy>> => {
  const mod = (await import(pathToFileURL(join(APP_ROOT, "constants", "local-rules.ts")).href)) as {
    POLICY_PROFILES: Record<string, SourcePolicy>;
  };
  return mod.POLICY_PROFILES;
};

/** 動画の識別子：教材ID（規定を当てるときは 教材ID--規定ID） */
export const lessonId = (courseId: string, policyId?: string | null) =>
  policyId ? `${courseId}--${policyId}` : courseId;

/** 引数の解析：<教材ID> [--policy=<規定ID>] */
export const parseArgs = (argv = process.argv.slice(2)) => {
  const courseId = argv.find((a) => !a.startsWith("--"));
  const policyId = argv.find((a) => a.startsWith("--policy="))?.slice("--policy=".length) ?? null;
  return { courseId, policyId, flags: new Set(argv.filter((a) => a.startsWith("--"))) };
};
