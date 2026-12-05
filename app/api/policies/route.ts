/**
 * POST /api/policies  社内規定 PDF を登録し、Claude API でルールを抽出する（T13）。
 *
 * Body：multipart/form-data（file：PDF、4MB まで）
 * 応答：{ id, status: "review", ruleCount } / { error }
 * - 会社の管理者（編集権限あり）だけ。OEM は登録しない（RLS でも断られる）
 * - 原本は保存しない。本文の書き起こしとハッシュ値（SHA-256）だけを残す
 * - 抽出したルールは「確認待ち」。管理者が確認・修正して有効にするまで教材生成に使わない
 */
import { createHash } from "node:crypto";

import { extractPolicy } from "@/lib/ai/policy-extract";
import type { ApiCallRecord } from "@/lib/ai/usage";
import { aiConfig } from "@/lib/ai/config";
import { recordAiUsage } from "@/lib/dal/ai-generations";
import { recordAiCalls } from "@/lib/dal/ai-usage";
import { recordAudit } from "@/lib/dal/audit";
import type { DalContext } from "@/lib/dal/context";
import { createPolicy, failExtraction, saveExtraction } from "@/lib/dal/policies";
import { getAdminContext } from "@/lib/session";

/** 実行時間の上限（秒）。生成 API と同じく、Vercel のどのプランでも有効な 300 秒。285 秒で打ち切る */
export const maxDuration = 300;
const HARD_STOP_MS = 285_000;
/** Vercel の関数が受け取れるのは 4.5MB まで。余裕をみて PDF は 4MB まで */
const MAX_PDF_BYTES = 4 * 1024 * 1024;

const fail = (error: string, status: number) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const admin = await getAdminContext();
  if (!admin?.session) return fail("ログインが必要です", 401);
  if (admin.session.mode === "oem") return fail("社内規定の登録は各社の管理者が行います", 403);
  const ctx: DalContext = { admin, isOem: false, db: { userId: admin.user.id, tenantId: admin.tenantDbId, partnerId: null } };

  let file: File | null = null;
  try {
    const form = await request.formData();
    const f = form.get("file");
    file = f instanceof File ? f : null;
  } catch {
    return fail("ファイルを受け取れませんでした（4MB を超えている可能性があります）", 400);
  }
  if (!file) return fail("PDF ファイルを選んでください", 400);
  if (file.size > MAX_PDF_BYTES) return fail("PDF は 4MB までです。ページを分けるか、画像の少ない PDF にしてください", 413);
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return fail("PDF ファイルではありません", 400);

  const cfg = aiConfig();
  if (!cfg.model || !cfg.hasKey) return fail("AI の設定がされていません（管理者に連絡してください）", 503);

  const fileName = file.name.replace(/[\\/]/g, "_").slice(0, 200) || "社内規定.pdf";
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const created = await createPolicy(ctx, { title: fileName.replace(/\.pdf$/i, ""), fileName, sha256 });
  if (!created.ok) return fail(created.error, created.status);
  // 原本は保存しないので、ファイル名とハッシュ値で「どのファイルを登録したか」を残す
  await recordAudit(ctx, { action: "policy.upload", targetType: "policy", targetId: created.id, metadata: { file_name: fileName, sha256, bytes: bytes.length } });

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), HARD_STOP_MS);
  const t0 = Date.now();
  try {
    // Claude API の呼び出しごとの使用量（抽出・書き起こしの2回）
    const calls: { kind: "extract" | "transcribe"; call: ApiCallRecord }[] = [];
    const out = await extractPolicy(bytes, abort.signal, { onCall: (kind, call) => void calls.push({ kind, call }) });
    for (const kind of ["extract", "transcribe"] as const) {
      await recordAiCalls(ctx, kind === "extract" ? "policy_extract" : "policy_transcribe", null,
        calls.filter((c) => c.kind === kind).map((c) => c.call));
    }
    console.info(
      `[policy] ${out.status} model=${out.model} in=${out.inputTokens} out=${out.outputTokens} rules=${out.rules.length} ${Date.now() - t0}ms`,
    );
    // 使用量を種類別に記録する（抽出・書き起こし。T14）
    const ms = Date.now() - t0;
    for (const [kind, u] of [["policy_extract", out.usage.extract], ["policy_transcribe", out.usage.transcribe]] as const) {
      if (!u.model) continue;
      await recordAiUsage(ctx, {
        kind, policyId: created.id, label: out.title || fileName, model: u.model, status: u.status,
        inputTokens: u.inputTokens, outputTokens: u.outputTokens, durationMs: ms, error: u.error,
      });
    }
    if (out.status !== "succeeded") {
      await failExtraction(ctx, created.id, out.text);
      return fail(out.error ?? "ルールを抽出できませんでした", 422);
    }
    await saveExtraction(ctx, created.id, { title: out.title, text: out.text, rules: out.rules });
    return Response.json({ id: created.id, status: "review", ruleCount: out.rules.length, textTruncated: out.textTruncated });
  } catch {
    await failExtraction(ctx, created.id, null).catch(() => {});
    return fail("規定の解析に失敗しました。もう一度お試しください", 500);
  } finally {
    clearTimeout(timer);
  }
}
