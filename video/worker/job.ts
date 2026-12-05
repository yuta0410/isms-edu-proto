// 書き出し（Cloud Run Jobs の1回の実行）。受付のサービスが JOB_ID を渡して起動する
// 1. R2 から依頼を読む（render-jobs/<jobId>/request.json）。終わっている依頼なら何もしない（二重に書き出さない）
// 2. VOICEVOX エンジン（同じコンテナの中）を起動する
// 3. 手元と同じ流れで 台本 → ナレーション → 書き出し（pipeline/script.ts・narrate.ts・render.ts）
// 4. MP4・chapters.json（・表紙）を依頼の output に置き、結果を callbackUrl に送る
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { ROOT } from "../pipeline/lib.ts";
import { narrate } from "../pipeline/narrate.ts";
import { render } from "../pipeline/render.ts";
import { writeScript } from "../pipeline/script.ts";
import {
  requestKey,
  sendCallback,
  stateKey,
  type CallbackBody,
  type Chapter,
  type JobState,
  type RenderRequest,
} from "./contract.ts";
import { getJson, putJson, putObject } from "./r2.ts";

const log = (severity: "INFO" | "WARNING" | "ERROR", message: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ severity, message, ...extra }));

const VOICEVOX_URL = process.env.VOICEVOX_URL ?? "http://127.0.0.1:50021";

/** 同じコンテナの VOICEVOX エンジンを起動し、応答するまで待つ */
async function startVoicevox(): Promise<ChildProcess | null> {
  const ok = async () => {
    try {
      return (await fetch(`${VOICEVOX_URL}/version`, { signal: AbortSignal.timeout(2_000) })).ok;
    } catch {
      return false;
    }
  };
  if (await ok()) return null;
  const bin = process.env.VOICEVOX_ENGINE_BIN ?? "/opt/voicevox_engine/run";
  const threads = String(Math.max(1, Math.min(cpus().length, 8)));
  const child = spawn(bin, ["--host", "127.0.0.1", "--port", "50021", "--cpu_num_threads", threads], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const t0 = Date.now();
  while (Date.now() - t0 < 180_000) {
    if (child.exitCode !== null) throw new Error(`VOICEVOX エンジンが止まりました（${child.exitCode}）`);
    if (await ok()) {
      log("INFO", "VOICEVOX エンジンが起動しました", { seconds: Math.round((Date.now() - t0) / 1000) });
      return child;
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  child.kill();
  throw new Error("VOICEVOX エンジンが3分以内に起動しませんでした");
}

async function main() {
  const jobId = process.env.JOB_ID ?? "";
  const bucket = process.env.STATE_BUCKET ?? "";
  const secret = process.env.RENDER_CALLBACK_SECRET ?? "";
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(jobId) || !bucket || !secret) throw new Error("JOB_ID・STATE_BUCKET・RENDER_CALLBACK_SECRET が必要です");

  const req = await getJson<RenderRequest>(bucket, requestKey(jobId));
  const state = await getJson<JobState>(bucket, stateKey(jobId));
  if (!req || !state) throw new Error(`依頼 ${jobId} が見つかりません`);
  if (state.status !== "queued") {
    log("WARNING", "この依頼はすでに始まっているか終わっています。書き出しません", { jobId, status: state.status });
    return;
  }
  const execution = process.env.CLOUD_RUN_EXECUTION ?? state.execution;
  const running: JobState = { ...state, status: "running", startedAt: new Date().toISOString(), execution };
  await putJson(bucket, stateKey(jobId), running);
  log("INFO", "書き出しを始めます", {
    jobId,
    lessonId: req.lesson.id,
    tenantId: req.tenantId,
    courseVersionId: req.courseVersionId,
    slides: req.lesson.slides.length,
    voice: `${req.voice.speaker_name}/${req.voice.style_name}`,
    execution,
  });

  let engine: ChildProcess | null = null;
  let result: CallbackBody;
  const t0 = Date.now();
  try {
    engine = await startVoicevox();
    const id = req.lesson.id;
    // 声は依頼の voice を使う（本線が DB に残す声と同じにするため。data/voice.json・VOICE_CONFIG_JSON より優先）
    process.env.VOICE_CONFIG_JSON = JSON.stringify(req.voice);
    writeScript(id, req.lesson, null);
    await narrate(id, true);
    render(id);
    const mp4 = join(ROOT, "out", `${id}.mp4`);
    const meta = JSON.parse(readFileSync(join(ROOT, "out", `${id}.chapters.json`), "utf8")) as {
      total_seconds: number;
      chapters: Chapter[];
    };
    const rec = JSON.parse(readFileSync(join(ROOT, "out", `${id}.render.json`), "utf8")) as { render_seconds: number };
    const { output } = req;
    const bytes = new Uint8Array(readFileSync(mp4));
    // MP4 の SHA-256 をメタデータに付ける（本線が R2 から読み直さずに済む）
    await putObject(output.bucket, output.key, bytes, {
      contentType: "video/mp4",
      overwrite: false,
      metadata: { sha256: createHash("sha256").update(bytes).digest("hex") },
    });
    await putObject(output.bucket, output.chaptersKey!, readFileSync(join(ROOT, "out", `${id}.chapters.json`)), {
      contentType: "application/json",
      overwrite: false,
    });
    const poster = join(ROOT, "out", `${id}-start.png`);
    if (output.posterKey && existsSync(poster))
      await putObject(output.bucket, output.posterKey, new Uint8Array(readFileSync(poster)), { contentType: "image/png", overwrite: false });
    result = {
      jobId,
      status: "succeeded",
      durationSec: meta.total_seconds,
      sizeBytes: bytes.length,
      renderSeconds: Math.round((Date.now() - t0) / 1000),
      chapters: meta.chapters.map(({ index, title, start, end }) => ({ index, title, start, end })),
      error: null,
    };
    log("INFO", "書き出しが終わりました", { ...result, chapters: result.chapters?.length, remotionSeconds: rec.render_seconds });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log("ERROR", "書き出しに失敗しました", { jobId, error: message });
    result = {
      jobId,
      status: "failed",
      durationSec: null,
      sizeBytes: null,
      renderSeconds: Math.round((Date.now() - t0) / 1000),
      chapters: null,
      error: message.slice(0, 500),
    };
  } finally {
    engine?.kill();
  }
  const done: JobState = { ...running, status: result.status, finishedAt: new Date().toISOString(), result };
  await putJson(bucket, stateKey(jobId), done);
  const callback = await sendCallback(req.callbackUrl, result, secret);
  await putJson(bucket, stateKey(jobId), { ...done, callback });
  log(callback.ok ? "INFO" : "WARNING", "結果を送りました", { jobId, callback });
  if (result.status === "failed") process.exitCode = 1;
}

main().catch((e) => {
  log("ERROR", "書き出しの準備に失敗しました", { error: e instanceof Error ? e.message : String(e) });
  process.exitCode = 1;
});
