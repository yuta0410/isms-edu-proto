/**
 * POST /api/generate  教材（スライドとクイズ）を Claude API で生成する（T09）。
 *
 * Body: { keyword: string, instruction?: string }
 * 会社の管理者の生成では、自社の有効な社内規定のルール（確認・有効化済み）をプロンプトに入れる（T13）
 * 応答：1行に1つの JSON（NDJSON）を順に送る。
 *   { type: "started", used, limit }                 … 生成を始めた（今月の回数を含む）
 *   { type: "attempt" | "writing" | "checking" | "retry", ... }  … 実際の進み具合
 *   { type: "done", deck }  /  { type: "error", error }
 * ログインが必要。会社の管理者（閲覧のみは不可）と OEM が使える。月の上限と連続実行の制限は DB で確かめる。
 */
import { aiConfig } from "@/lib/ai/config";
import { generateDeck, type GenerateProgress } from "@/lib/ai/generate";
import { finishGeneration, startGeneration } from "@/lib/dal/ai-generations";
import type { DalContext } from "@/lib/dal/context";
import { getActivePolicyRules } from "@/lib/dal/policies";
import { getAdminContext } from "@/lib/session";
import type { SlideDeck } from "@/lib/types";

/**
 * 実行時間の上限（秒）。Vercel（Fluid Compute）の上限は Hobby 300秒、Pro・Enterprise 800秒で、
 * ストリーミングで返す時間も含まれる。300 はどのプランでも有効。
 * 生成は 1〜2 分かかるため、作り直しは開始から AI_RETRY_DEADLINE_SEC（既定150秒）までに限り、
 * 285 秒で打ち切って「時間切れ」を返す（Vercel に強制終了されて結果が記録されないことを防ぐ）
 */
export const maxDuration = 300;
const HARD_STOP_MS = 285_000;
const HEARTBEAT_MS = 15_000;

type Event =
  | GenerateProgress
  | { type: "started"; used: number; limit: number }
  | { type: "done"; deck: SlideDeck }
  | { type: "error"; error: string };

const fail = (error: string, status: number) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const admin = await getAdminContext();
  if (!admin?.session) return fail("ログインが必要です", 401);
  const isOem = admin.session.mode === "oem";
  const ctx: DalContext = {
    admin,
    isOem,
    db: { userId: admin.user.id, tenantId: isOem ? null : admin.tenantDbId, partnerId: isOem ? admin.partnerDbId : null },
  };

  let keyword = "";
  let instruction = "";
  try {
    const body = (await request.json()) as { keyword?: unknown; instruction?: unknown };
    keyword = String(body?.keyword ?? "").trim();
    instruction = String(body?.instruction ?? "").trim();
  } catch {
    return fail("送信内容が正しくありません", 400);
  }
  if (!keyword) return fail("テーマを入力してください", 400);
  if (keyword.length > 100) return fail("テーマは100字以内にしてください", 400);
  if (instruction.length > 2000) return fail("追加指示は2000字以内にしてください", 400);

  const cfg = aiConfig();
  if (!cfg.model || !cfg.hasKey) return fail("AI の設定がされていません（管理者に連絡してください）", 503);

  // 自社の有効な社内規定のルール（管理者が確認して有効にしたものだけ。OEM の生成では使わない）
  const policyRules = await getActivePolicyRules(ctx);
  const started = await startGeneration(ctx, keyword, cfg.model);
  if (!started.ok) return fail(started.error, started.status);

  const encoder = new TextEncoder();
  const t0 = Date.now();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: Event) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {
          // 画面が閉じられた後は送らない（生成と記録は最後まで行う）
        }
      };
      send({ type: "started", used: started.usage.used + 1, limit: started.usage.limit });
      // AI が考えている間も通信が切れないよう、空行を定期的に送る（画面は空行を読み飛ばす）
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(String.fromCharCode(10)));
        } catch {
          // 閉じられた後
        }
      }, HEARTBEAT_MS);
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), HARD_STOP_MS);
      const outcome = await generateDeck(
        { keyword, instruction, companyName: started.usage.companyName, policyRules },
        send,
        stop.signal,
      ).catch((): Awaited<ReturnType<typeof generateDeck>> => ({
        status: "failed", deck: null, model: cfg.model ?? "", attempts: 0, inputTokens: 0, outputTokens: 0,
        error: "生成中に問題が起きました",
      }));
      clearInterval(heartbeat);
      clearTimeout(timer);
      await finishGeneration(ctx, started.id, { ...outcome, durationMs: Date.now() - t0 });
      console.info(`[ai] 生成 ${outcome.status}：${outcome.attempts}回・入力 ${outcome.inputTokens}・出力 ${outcome.outputTokens} トークン・${Math.round((Date.now() - t0) / 1000)}秒`);
      if (outcome.deck) send({ type: "done", deck: outcome.deck });
      else send({ type: "error", error: outcome.error ?? "生成に失敗しました" });
      try {
        controller.close();
      } catch {
        // すでに閉じられている
      }
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
