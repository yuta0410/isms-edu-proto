/**
 * 発行済みの証跡 PDF の再ダウンロード（T15）。凍結したスナップショットから作り直し、
 * 発行時に記録したハッシュ値と一致するときだけ返す（一致しなければ別物なので返さない）。
 */
import { getDalContext } from "@/lib/dal/context";
import { getEvidence } from "@/lib/dal/evidence";
import { pdfResponse, renderEvidencePdf, sha256Hex } from "@/lib/export/evidence-pdf";

export const maxDuration = 60;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getDalContext();
  if (!ctx) return Response.json({ error: "ログインが必要です" }, { status: 401 });
  const { id } = await params;
  const ev = await getEvidence(ctx, id);
  if (!ev || !ev.pdfSha256) return Response.json({ error: "証跡が見つかりません" }, { status: 404 });
  const pdf = await renderEvidencePdf(ev.snapshot);
  const sha = sha256Hex(pdf);
  if (sha !== ev.pdfSha256) {
    console.error("[evidence] 再作成した PDF のハッシュ値が発行時と一致しません", ev.snapshot.report_no);
    return Response.json({ error: "発行時と同じ PDF を作れませんでした（運営に連絡してください）" }, { status: 409 });
  }
  return pdfResponse(pdf, ev.snapshot.report_no, sha);
}
