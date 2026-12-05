/**
 * 書き出し用のサーバー（video/worker/）からの完了の知らせ。docs/render-contract.md
 * - X-Render-Signature（本文の HMAC-SHA256。鍵は RENDER_CALLBACK_SECRET）を確かめた知らせだけを受け付ける
 * - 同じ jobId の2回目以降は記録しない（200 を返す）
 * - ログには jobId と結果の種類だけを出す（本文・個人の情報は出さない）
 */
import { receiveRenderCallback } from "@/lib/dal/render-jobs";

/** 本文の大きさの上限（チャプター100個でも十分な大きさ） */
const MAX_BODY = 64 * 1024;

export async function POST(request: Request): Promise<Response> {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return Response.json({ ok: false, error: "本文が大きすぎます" }, { status: 413 });
  try {
    const res = await receiveRenderCallback(raw, request.headers.get("x-render-signature"));
    console.info(`[render] 完了の知らせ：HTTP ${res.status}${res.body.applied === false ? "（重複のため無視）" : ""}`);
    return Response.json(res.body, { status: res.status });
  } catch (e) {
    console.error("[render] 完了の知らせの処理に失敗", e instanceof Error ? e.name : "unknown");
    return Response.json({ ok: false, error: "failed" }, { status: 500 });
  }
}
