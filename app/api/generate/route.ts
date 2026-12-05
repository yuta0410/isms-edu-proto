/**
 * POST /api/generate  教材（スライドとクイズ）を Claude API で生成する（T09）。
 *
 * Body: { keyword: string, instruction?: string, baseVersionId?: string, options?: { length, quizCount, audience } }
 * options は教材の長さ（short・standard・long）・確認テストの問題数（5・8・10）・対象（all・new_hire・manager）。省くと既定（標準・8問・全社員向け）
 * baseVersionId があれば「標準教材＋自社規定の差し込み」（T14）：自社のルールのスライドと追加の問題だけを作って元の教材に入れる
 * 会社の管理者の生成では、自社の有効な社内規定のルール（確認・有効化済み）をプロンプトに入れる（T13）
 * 応答：1行に1つの JSON（NDJSON）を順に送る。
 *   { type: "started", used, limit }                 … 生成を始めた（今月の回数を含む）
 *   { type: "attempt" | "writing" | "checking" | "retry", ... }  … 実際の進み具合
 *   { type: "done", deck }  /  { type: "error", error }
 * ログインが必要。会社の管理者（閲覧のみは不可）と OEM が使える。月の上限と連続実行の制限は DB で確かめる。
 */
import { aiConfig } from "@/lib/ai/config";
import { customizeDeck, generateDeck, type GenerateProgress } from "@/lib/ai/generate";
import type { ApiCallRecord } from "@/lib/ai/usage";
import { finishGeneration, startGeneration } from "@/lib/dal/ai-generations";
import { type GenerateOptions, parseGenerateOptions } from "@/lib/generate-options";
import { recordAiCalls } from "@/lib/dal/ai-usage";
import type { DalContext } from "@/lib/dal/context";
import { getApprovedVersionForUse } from "@/lib/dal/courses";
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
  | { type: "started"; used: number; limit: number | null }
  | { type: "done"; deck: SlideDeck; generationId: string; sourceVersionId: string | null }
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
  let baseVersionId = "";
  let options: GenerateOptions | null = null;
  try {
    const body = (await request.json()) as { keyword?: unknown; instruction?: unknown; baseVersionId?: unknown; options?: unknown };
    keyword = String(body?.keyword ?? "").trim();
    instruction = String(body?.instruction ?? "").trim();
    baseVersionId = String(body?.baseVersionId ?? "").trim();
    options = parseGenerateOptions(body?.options);
  } catch {
    return fail("送信内容が正しくありません", 400);
  }
  if (!options) return fail("教材の長さ・問題数・対象の値が正しくありません", 400);
  // 標準教材＋自社規定の差し込み（T14）：元にする承認済みの版
  let base: Awaited<ReturnType<typeof getApprovedVersionForUse>> = null;
  if (baseVersionId) {
    if (isOem) return fail("自社規定の差し込みは各社の管理者が行います", 403);
    if (!/^[0-9a-f-]{36}$/i.test(baseVersionId)) return fail("元にする教材が見つかりません", 400);
    base = await getApprovedVersionForUse(ctx, baseVersionId);
    if (!base) return fail("元にする教材が見つかりません（確認済みの教材だけ使えます）", 404);
    keyword = `${(base.deck.title ?? base.deck.keyword).slice(0, 80)}（自社規定の差し込み）`;
  }
  if (!keyword) return fail("テーマを入力してください", 400);
  if (keyword.length > 100 && !base) return fail("テーマは100字以内にしてください", 400);
  if (instruction.length > 2000) return fail("追加指示は2000字以内にしてください", 400);

  const cfg = aiConfig();
  if (!cfg.model || !cfg.hasKey) return fail("AI の設定がされていません（管理者に連絡してください）", 503);

  // 自社の有効な社内規定のルール（管理者が確認して有効にしたものだけ。OEM の生成では使わない）
  const policyRules = await getActivePolicyRules(ctx);
  if (base && policyRules.length === 0 && !instruction) {
    return fail("差し込む自社のルールがありません。「社内規定」で規定を有効にするか、追加指示を入力してください", 400);
  }
  // 契約プランで使えるか・月の上限は DB の関数が確かめる（0015）
  const started = await startGeneration(ctx, keyword, cfg.model, base ? "deck_customize" : "deck_generate");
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
      // Claude API の呼び出しごとの使用量（作り直しも1回ずつ）。生成の記録の後でまとめて保存する
      const calls: ApiCallRecord[] = [];
      const hooks = { onCall: (c: ApiCallRecord) => void calls.push(c) };
      const outcome = await (base
        ? customizeDeck({ base: base.deck, instruction, companyName: started.usage.companyName, policyRules }, send, stop.signal, hooks)
        : generateDeck({ keyword, instruction, companyName: started.usage.companyName, policyRules, options: options! }, send, stop.signal, hooks)
      ).catch((): Awaited<ReturnType<typeof generateDeck>> => ({
        status: "failed", deck: null, model: cfg.model ?? "", attempts: 0, inputTokens: 0, outputTokens: 0,
        error: "生成中に問題が起きました",
      }));
      clearInterval(heartbeat);
      clearTimeout(timer);
      await finishGeneration(ctx, started.id, { ...outcome, durationMs: Date.now() - t0 });
      await recordAiCalls(ctx, base ? "deck_customize" : "deck_generate", started.id, calls);
      console.info(`[ai] 生成 ${outcome.status}：${outcome.attempts}回・入力 ${outcome.inputTokens}・出力 ${outcome.outputTokens} トークン・${Math.round((Date.now() - t0) / 1000)}秒${base ? "" : `・${options!.length}/${options!.quizCount}問/${options!.audience}`}`);
      if (outcome.adjustments?.length) console.info(`[ai] 数の調整：${outcome.adjustments.join(" / ")}`);
      if (outcome.deck) send({ type: "done", deck: outcome.deck, generationId: started.id, sourceVersionId: base?.versionId ?? null });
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
