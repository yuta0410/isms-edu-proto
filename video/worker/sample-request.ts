// 確認用の依頼の本文を作る（本線の docs/render-contract.md の形。中身は constants の教材から。
// 本番の依頼は本線が DB の承認した版から作る：lib/render/contract.ts の buildRenderLesson）
//   node worker/sample-request.ts <教材ID> --job=<jobId> --bucket=<バケット> --callback=<URL> [--source=<出典の key>]... > req.json
// 書き出し先は videos/worker-test/<jobId>.mp4（chapters.json・表紙も同じ場所）
// 本線の決まりで policy は常に null（社内規定の内容はスライドの文章に入っている）。手元の --policy の版は作れない
import { createHash, randomUUID } from "node:crypto";
import { publicSource, sourceLabel } from "../../lib/sources.ts";
import { lessonId, loadCourses, parseArgs, readJson } from "../pipeline/lib.ts";
import type { VoiceConfig } from "../pipeline/tts/provider.ts";

const { courseId } = parseArgs();
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const jobId = arg("job");
const bucket = arg("bucket");
const callbackUrl = arg("callback");
if (!courseId || !jobId || !bucket || !callbackUrl) {
  console.error("使い方: node worker/sample-request.ts <教材ID> --job=<jobId> --bucket=<バケット> --callback=<URL> [--source=<key>]");
  process.exit(1);
}
const course = (await loadCourses()).find((c) => c.id === courseId);
if (!course) throw new Error(`教材 ${courseId} がありません`);
const sources = process.argv
  .filter((a) => a.startsWith("--source="))
  .map((a) => {
    const s = publicSource(a.slice("--source=".length));
    if (!s) throw new Error(`出典の key がありません：${a}`);
    return sourceLabel(s);
  });
const lesson = {
  ...course,
  id: lessonId(courseId, null),
  chapters: [
    { index: 0, title: "はじめに" },
    ...course.slides.map((s, i) => ({ index: i + 1, title: s.title })),
    { index: course.slides.length + 1, title: "まとめ" },
  ],
  public_sources: sources,
  policy: null,
};
const base = `videos/worker-test/${jobId}`;
process.stdout.write(
  JSON.stringify({
    contract_version: 1,
    jobId,
    tenantId: null,
    courseVersionId: randomUUID(),
    contentHash: createHash("sha256").update(JSON.stringify(lesson)).digest("hex"),
    lesson,
    voice: readJson<VoiceConfig>("data/voice.json"),
    output: { bucket, key: `${base}.mp4`, posterKey: `${base}.png` },
    callbackUrl,
  }),
);
