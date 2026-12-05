// 教材 → 動画台本（script.json）と仮のタイムライン（timeline.json。音声なし・見積もりの長さ）を作る
// 使い方: node pipeline/script.ts <教材ID> [--policy=<規定ID>]
//   例: node pipeline/script.ts password-mfa --policy=d
//   出力: public/lessons/<動画ID>/script.json・timeline.json
//   すでに音声がある（narration.json がある）ときは timeline.json を上書きしない（node pipeline/narrate.ts で作り直す）
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildLessonScript } from "../src/script/buildScript.ts";
import { buildTimeline } from "../src/script/timeline.ts";
import type { SourceCourse, SourcePolicy } from "../src/types.ts";
import {
  ROOT,
  lessonId,
  loadCourses,
  loadPolicies,
  parseArgs,
  readFormat,
  readOverrides,
  writeJson,
} from "./lib.ts";

export const makeScript = async (courseId: string, policyId: string | null) => {
  const courses = await loadCourses();
  const course = courses.find((c) => c.id === courseId);
  if (!course)
    throw new Error(
      `教材「${courseId}」がありません。候補: ${courses.map((c) => c.id).join("、")}`,
    );
  const policies = await loadPolicies();
  const policy = policyId ? policies[policyId] : null;
  if (policyId && !policy)
    throw new Error(
      `社内規定「${policyId}」がありません。候補: ${Object.keys(policies).join("、")}`,
    );
  return writeScript(lessonId(courseId, policyId), course, policy);
};

/** 教材の中身（本線の Course と同じ形）から台本を作る。書き出し用のサーバー（video/worker）は DB の教材をここに渡す */
export const writeScript = (id: string, course: SourceCourse, policy: SourcePolicy | null) => {
  const format = readFormat();
  const script = buildLessonScript({ course, policy, format, overrides: readOverrides() });
  writeJson(`public/lessons/${id}/script.json`, script);
  if (!existsSync(join(ROOT, "public", "lessons", id, "narration.json")))
    writeJson(`public/lessons/${id}/timeline.json`, buildTimeline({ script, format }));
  return { id, script };
};

if (import.meta.main) {
  const { courseId, policyId } = parseArgs();
  if (!courseId) {
    console.error("使い方: node pipeline/script.ts <教材ID> [--policy=<規定ID>]");
    process.exit(1);
  }
  const { id, script } = await makeScript(courseId, policyId);
  const chars = script.scenes.reduce(
    (a, s) => a + s.segments.reduce((b, g) => b + g.speech.length, 0),
    0,
  );
  console.log(
    `台本 → public/lessons/${id}/script.json（場面 ${script.scenes.length}・チャプター ${script.chapters.length}・ナレーション ${chars}字・見積もり ${Math.floor(script.estimated_seconds / 60)}分${script.estimated_seconds % 60}秒）`,
  );
}
