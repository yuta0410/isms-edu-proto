// 教材1本を、台本 → ナレーション → 書き出し までまとめて行う
// 使い方: node pipeline/lesson.ts <教材ID> [--policy=<規定ID>] [--force]
//   例: node pipeline/lesson.ts password-mfa --policy=d
//   出力: out/<動画ID>.mp4・.chapters.json・.render.json・-{start,mid,end}.png
import { lessonId, parseArgs } from "./lib.ts";
import { narrate } from "./narrate.ts";
import { render } from "./render.ts";
import { makeScript } from "./script.ts";

const { courseId, policyId, flags } = parseArgs();
if (!courseId) {
  console.error("使い方: node pipeline/lesson.ts <教材ID> [--policy=<規定ID>] [--force]");
  process.exit(1);
}
await makeScript(courseId, policyId);
const id = lessonId(courseId, policyId);
await narrate(id, flags.has("--force"));
render(id);
