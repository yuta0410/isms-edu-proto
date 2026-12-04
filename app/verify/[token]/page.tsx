/**
 * 証跡 PDF の検証ページ（T15）。ログイン不要。PDF の QR コード・URL から開く。
 * 照合に必要な最小限の情報（文書番号・会社名・発行日時・人数・ハッシュ値）だけを表示し、受講者の氏名は出さない。
 */
import type { Metadata } from "next";
import { ShieldCheck } from "lucide-react";

import { PdfHashCheck } from "@/components/evidence/pdf-hash-check";
import { verifyEvidence } from "@/lib/dal/evidence";

export const metadata: Metadata = { title: "証跡の検証", robots: { index: false, follow: false } };

export default async function VerifyPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ev = await verifyEvidence(token);
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 px-4 py-10">
      <header className="flex items-center gap-2">
        <ShieldCheck className="size-5 text-primary" />
        <h1 className="font-heading text-lg font-semibold">証跡 PDF の検証</h1>
      </header>
      {!ev ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
          この URL の証跡は見つかりませんでした。QR コードや URL が正しいか確認してください。
        </p>
      ) : (
        <>
          <section className="rounded-md border bg-card">
            <dl className="divide-y text-sm">
              {[
                ["文書名", ev.title],
                ["文書番号", ev.reportNo],
                ["対象企業", ev.company],
                ["発行日時", ev.issuedAt],
                ["対象期間", ev.periodLabel ?? "—"],
                ["受講者", ev.targets === null ? "—" : `対象 ${ev.targets} 名・修了 ${ev.completed ?? 0} 名`],
              ].map(([k, v]) => (
                <div key={k} className="flex gap-4 px-4 py-2">
                  <dt className="w-24 shrink-0 text-muted-foreground">{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
              <div className="flex gap-4 px-4 py-2">
                <dt className="w-24 shrink-0 text-muted-foreground">ハッシュ値</dt>
                <dd className="break-all font-mono text-xs">{ev.pdfSha256}</dd>
              </div>
            </dl>
          </section>
          <section className="flex flex-col gap-2">
            <h2 className="text-sm font-semibold">お手元の PDF と照合する</h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              発行時に記録したハッシュ値（SHA-256。ファイルの中身から計算する64桁の値）と、お手元の PDF のハッシュ値を比べます。1文字でも書き換えられていれば一致しません。
            </p>
            <PdfHashCheck expected={ev.pdfSha256} />
          </section>
        </>
      )}
    </main>
  );
}
