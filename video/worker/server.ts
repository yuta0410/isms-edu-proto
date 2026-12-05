// 書き出しの依頼の受付（Cloud Run のサービス）。重い書き出しはしない：依頼を R2 に記録し、Cloud Run Jobs を起動して 202 を返す
//   POST /render            依頼（Authorization: Bearer {RENDER_WORKER_SECRET}）
//   GET  /render/<jobId>    状態（同じ Bearer）
//   GET  /health            生存確認（/healthz は Cloud Run が予約していて届かない）
//   POST /_test/callback    確認用の結果の受け取り口（ENABLE_TEST_CALLBACK=1 のときだけ。署名を確かめてログに出す）
// 同じ jobId がもう一度来たら、書き出しはせず今の状態を返す（終わっていれば結果をもう一度送る）
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { runJob, runningCount } from "./cloudrun.ts";
import {
  bearerOk,
  requestKey,
  sendCallback,
  signatureOk,
  stateKey,
  validateRequest,
  type JobState,
  type RenderRequest,
} from "./contract.ts";
import { deleteObject, getJson, putJson, R2Error } from "./r2.ts";

const MAX_BODY = 1_000_000;
/** 同時に動かす書き出しの上限（費用の上限にもなる）。超えたら 429 を返し、本線が後で送り直す */
const MAX_RUNNING = Number(process.env.MAX_RUNNING ?? 2);
const STATE_BUCKET = () => {
  const b = process.env.STATE_BUCKET?.trim();
  if (!b) throw new Error("STATE_BUCKET がありません");
  return b;
};

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

/** ログは1行の JSON（Cloud Logging で読める形）。秘密の値・教材の本文は出さない */
const log = (severity: "INFO" | "WARNING" | "ERROR", message: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ severity, message, ...extra }));

async function accept(req: RenderRequest, res: ServerResponse) {
  const bucket = STATE_BUCKET();
  const now = new Date().toISOString();
  // 同じ jobId なら混み具合によらず今の状態を返す（二重に書き出さない）
  const prev = await getJson<JobState>(bucket, stateKey(req.jobId));
  if (prev) return duplicate(req, res);
  if ((await runningCount()) >= MAX_RUNNING) {
    res.setHeader("retry-after", "120");
    return json(res, 429, { error: `書き出しが混み合っています（同時に ${MAX_RUNNING} 本まで）。しばらくしてから送り直してください` });
  }
  try {
    // 同じ jobId の記録が先にあれば R2 が 412 を返す（同時に2回来ても1回だけ通る）
    await putJson(bucket, requestKey(req.jobId), req, false);
  } catch (e) {
    if (e instanceof R2Error && e.status === 412) return duplicate(req, res);
    throw e;
  }
  const state: JobState = { jobId: req.jobId, status: "queued", receivedAt: now };
  await putJson(bucket, stateKey(req.jobId), state);
  try {
    const execution = await runJob(req.jobId);
    await putJson(bucket, stateKey(req.jobId), { ...state, execution });
    log("INFO", "書き出しを受け付けました", { jobId: req.jobId, execution });
    json(res, 202, { jobId: req.jobId, status: "queued" });
  } catch (e) {
    // 起動できなければ記録を消す（同じ jobId で送り直せるように）
    await deleteObject(bucket, stateKey(req.jobId)).catch(() => undefined);
    await deleteObject(bucket, requestKey(req.jobId)).catch(() => undefined);
    log("ERROR", "書き出しの起動に失敗しました", { jobId: req.jobId, error: e instanceof Error ? e.message : String(e) });
    json(res, 503, { error: "書き出しを始められませんでした。しばらくしてから送り直してください" });
  }
}

async function duplicate(req: RenderRequest, res: ServerResponse) {
  const state = await getJson<JobState>(STATE_BUCKET(), stateKey(req.jobId));
  log("INFO", "同じ jobId の依頼（書き出しはしない）", { jobId: req.jobId, status: state?.status ?? "unknown" });
  // 終わっていれば、結果をもう一度送る（前の送信を受け取れなかったとき用）。送り先は最初の依頼のもの
  if (state?.result && (state.status === "succeeded" || state.status === "failed")) {
    const first = await getJson<RenderRequest>(STATE_BUCKET(), requestKey(req.jobId));
    const secret = process.env.RENDER_CALLBACK_SECRET;
    if (first && secret) void sendCallback(first.callbackUrl, state.result, secret);
  }
  json(res, 202, { jobId: req.jobId, status: state?.status ?? "queued", duplicate: true });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true });

    if (req.method === "POST" && url.pathname === "/_test/callback" && process.env.ENABLE_TEST_CALLBACK === "1") {
      const raw = await readBody(req);
      const secret = process.env.RENDER_CALLBACK_SECRET ?? "";
      const valid = signatureOk(raw, req.headers["x-render-signature"] as string | undefined, secret);
      const body = JSON.parse(raw) as Record<string, unknown>;
      log(valid ? "INFO" : "WARNING", "確認用の受け取り口に結果が届きました", {
        signatureValid: valid,
        jobId: body.jobId,
        status: body.status,
        durationSec: body.durationSec,
        sizeBytes: body.sizeBytes,
        renderSeconds: body.renderSeconds,
        chapters: Array.isArray(body.chapters) ? body.chapters.length : null,
        error: body.error,
      });
      return json(res, valid ? 200 : 401, { ok: valid });
    }

    if (url.pathname === "/render" || url.pathname.startsWith("/render/")) {
      if (!bearerOk(req.headers.authorization, process.env.RENDER_WORKER_SECRET)) return json(res, 401, { error: "認証できません" });
      if (req.method === "POST" && url.pathname === "/render") {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          return json(res, e instanceof Error && e.message === "too_large" ? 413 : 400, { error: "本文が JSON ではないか、大きすぎます" });
        }
        const v = validateRequest(body);
        if (!v.ok) return json(res, 400, { error: v.error });
        return await accept(v.req, res);
      }
      const id = url.pathname.slice("/render/".length);
      if (req.method === "GET" && /^[A-Za-z0-9_-]{8,100}$/.test(id)) {
        const state = await getJson<JobState>(STATE_BUCKET(), stateKey(id));
        return state ? json(res, 200, state) : json(res, 404, { error: "見つかりません" });
      }
    }
    json(res, 404, { error: "見つかりません" });
  } catch (e) {
    log("ERROR", "処理に失敗しました", { path: url.pathname, error: e instanceof Error ? e.message : String(e) });
    if (!res.headersSent) json(res, 500, { error: "処理に失敗しました" });
  }
});

const port = Number(process.env.PORT ?? 8080);
server.listen(port, () => log("INFO", `書き出しの受付を開始しました（ポート ${port}）`));
