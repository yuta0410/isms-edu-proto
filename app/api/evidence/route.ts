/**
 * 証跡 PDF の発行（T15）。POST { from, to, courseId?, groupId? }
 * 発行時点のデータを凍結して記録し、サーバーで PDF を作って R2（非公開）に保存し、
 * そのハッシュ値（SHA-256）を記録してから返す。保存した PDF は上書きしない。
 * 会社の管理者（編集権限あり）だけ（RLS）。
 */
import { getDalContext } from "@/lib/dal/context";
import { recordAudit } from "@/lib/dal/audit";
import { cleanFilters, evidenceObjectKey, issueEvidence, setPdfHash } from "@/lib/dal/evidence";
import { pdfResponse, renderEvidencePdf, sha256Hex } from "@/lib/export/evidence-pdf";
import { putObject, r2Config, R2Error } from "@/lib/storage/r2";

export const maxDuration = 60;

const fail = (error: string, status: number) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const ctx = await getDalContext();
  if (!ctx) return fail("ログインが必要です", 401);
  if (ctx.isOem || !ctx.db.tenantId) return fail("証跡には受講者の氏名が含まれるため、各社の管理者が発行します", 403);
  if (!r2Config()) return fail("PDF の保存先が設定されていないため発行できません（運営に連絡してください）", 503);
  let filters;
  try {
    filters = cleanFilters((await request.json()) as Record<string, unknown>);
  } catch {
    filters = null;
  }
  if (!filters) return fail("期間を正しく指定してください（開始日が終了日より後になっていないか確認してください）", 400);
  const issued = await issueEvidence(ctx, filters);
  if (!issued.ok) return fail(issued.error, issued.status);
  try {
    const pdf = await renderEvidencePdf(issued.snapshot);
    const sha = sha256Hex(pdf);
    // 発行した PDF そのものを保存する（後でプログラムやフォントが変わっても、同じファイルを渡せる）
    await putObject(evidenceObjectKey(ctx.db.tenantId, issued.id), pdf, {
      contentType: "application/pdf",
      metadata: { sha256: sha, "report-no": issued.snapshot.report_no },
      overwrite: false,
    });
    if (!(await setPdfHash(ctx, issued.id, sha))) return fail("PDF のハッシュ値を記録できませんでした", 500);
    await recordAudit(ctx, {
      action: "evidence.issue",
      targetType: "evidence_report",
      targetId: issued.id,
      metadata: { report_no: issued.snapshot.report_no, from: filters.from, to: filters.to, learners: issued.snapshot.learners.length, sha256: sha },
    });
    return pdfResponse(pdf, issued.snapshot.report_no, sha);
  } catch (e) {
    console.error("[evidence] PDF の作成・保存に失敗", e instanceof R2Error ? `R2 ${e.status}` : e instanceof Error ? e.name : "unknown");
    return fail("PDF を作成・保存できませんでした。もう一度お試しください", 500);
  }
}
