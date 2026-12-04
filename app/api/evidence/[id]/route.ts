/**
 * 発行済みの証跡 PDF の再ダウンロード（T15）。R2（非公開）に保存した発行時の PDF を、
 * 期限付きの署名URL（5分）で渡す。返すのは { url }。権限は DB（RLS）で確かめてから URL を作る。
 * 保存より前に発行した証跡（PDF がまだない）は、スナップショットから作り直し、
 * 発行時のハッシュ値と一致したときだけ保存して渡す。
 */
import { recordAudit } from "@/lib/dal/audit";
import { getDalContext } from "@/lib/dal/context";
import { evidenceObjectKey, getEvidence } from "@/lib/dal/evidence";
import { renderEvidencePdf, sha256Hex } from "@/lib/export/evidence-pdf";
import { headObject, presignGet, putObject, r2Config, R2Error } from "@/lib/storage/r2";

export const maxDuration = 60;

const fail = (error: string, status: number) => Response.json({ error }, { status });

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getDalContext();
  if (!ctx) return fail("ログインが必要です", 401);
  if (!r2Config()) return fail("PDF の保存先が設定されていません（運営に連絡してください）", 503);
  const { id } = await params;
  const ev = await getEvidence(ctx, id);
  if (!ev || !ev.pdfSha256) return fail("証跡が見つかりません", 404);
  const key = evidenceObjectKey(ev.tenantId, id);
  const reportNo = ev.snapshot.report_no;
  try {
    const head = await headObject(key);
    if (head) {
      if (head.metadata.sha256 && head.metadata.sha256 !== ev.pdfSha256) {
        console.error("[evidence] 保存した PDF の記録が発行時のハッシュ値と一致しません", reportNo);
        return fail("保存した PDF が発行時の記録と一致しません（運営に連絡してください）", 409);
      }
    } else {
      const pdf = await renderEvidencePdf(ev.snapshot);
      if (sha256Hex(pdf) !== ev.pdfSha256) {
        console.error("[evidence] 保存前の証跡を作り直したが、発行時のハッシュ値と一致しません", reportNo);
        return fail("発行時と同じ PDF を用意できませんでした（運営に連絡してください）", 409);
      }
      await putObject(key, pdf, { contentType: "application/pdf", metadata: { sha256: ev.pdfSha256, "report-no": reportNo }, overwrite: false }).catch((e) => {
        if (!(e instanceof R2Error && e.status === 412)) throw e; // 同時に保存された場合はそのまま使う
      });
    }
    await recordAudit(ctx, { action: "evidence.download", targetType: "evidence_report", targetId: id, metadata: { report_no: reportNo } });
    const url = presignGet(key, { expiresSec: 300, downloadName: `証跡_${reportNo}.pdf`, contentType: "application/pdf" });
    return Response.json({ url }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[evidence] 再ダウンロードの準備に失敗", e instanceof R2Error ? `R2 ${e.status}` : e instanceof Error ? e.name : "unknown");
    return fail("ダウンロードを準備できませんでした。もう一度お試しください", 500);
  }
}
