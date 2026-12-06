/**
 * 教材の印刷・PDF 用の表示（T14。対面研修用）。A4 横に1ページ1スライドで並べ、最後に確認テストと解答を付ける。
 * ブラウザの印刷で「PDF に保存」を選ぶと PDF になる（ライブラリは使わない）。管理者のログインが必要（RLS つき）。
 */
import { notFound } from "next/navigation";

import { PrintButton } from "@/components/print/print-button";
import { requireDalContext } from "@/lib/dal/context";
import { getVersion } from "@/lib/dal/courses";
import { deckPublicSources, PUBLIC_SOURCE_NOTE, sourceHeading, sourceLabel } from "@/lib/sources";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PrintCoursePage({ params }: { params: Promise<{ versionId: string }> }) {
  const { versionId } = await params;
  if (!UUID.test(versionId)) notFound();
  const ctx = await requireDalContext();
  const v = await getVersion(ctx, versionId);
  if (!v) notFound();
  const d = v.deck;
  const state =
    v.status === "draft" ? (v.scope === "standard" ? "下書き（未提供）" : "下書き（未承認）") : v.scope === "standard" && v.supervision === "unsupervised" ? "監修前" : v.supervision === "supervised" ? "監修済み" : null;
  const sess = ctx.admin.session;
  const company = sess?.mode === "tenant" ? (sess.tenants.find((t) => t.id === sess.tenantId)?.name ?? null) : null;

  return (
    <div className="bg-muted/40 print:bg-white">
      <style>{`@page { size: A4 landscape; margin: 12mm; } @media print { .no-print { display: none !important; } .sheet { box-shadow: none !important; margin: 0 !important; break-after: page; } }`}</style>
      <div className="no-print sticky top-0 z-10 flex items-center justify-between gap-4 border-b bg-card px-6 py-2">
        <p className="text-sm text-muted-foreground">
          「{d.title}」第{v.versionNo}版{state ? `（${state}）` : ""}。印刷の画面で送り先を「PDF に保存」にすると PDF になります（用紙は A4 横）。
        </p>
        <PrintButton />
      </div>
      <main className="mx-auto flex max-w-[297mm] flex-col gap-6 py-6 print:gap-0 print:py-0">
        <section className="sheet flex aspect-[297/210] flex-col justify-center gap-4 bg-[#1e3a5f] p-[14mm] text-white shadow">
          <p className="text-lg text-blue-200">情報セキュリティ教育</p>
          <h1 className="text-4xl font-bold leading-tight">{d.title}</h1>
          {d.description && <p className="text-lg text-slate-200">{d.description}</p>}
          <p className="mt-auto text-sm text-blue-200">
            {[company, `第${v.versionNo}版`, state, d.estimated_minutes ? `目安 ${d.estimated_minutes} 分` : null].filter(Boolean).join("　｜　")}
          </p>
        </section>
        {d.slides.map((s, i) => (
          <section key={i} className="sheet flex aspect-[297/210] flex-col border-t-[3mm] border-[#1e3a5f] bg-white p-[12mm] text-slate-900 shadow">
            <h2 className="text-3xl font-bold leading-snug">{s.title}</h2>
            <ul className="mt-6 flex flex-col gap-4 text-2xl leading-relaxed">
              {s.bullets.map((b, k) => (
                <li key={k} className={(s.emphasis ?? []).some((w) => b.includes(w)) ? "font-bold text-blue-700" : ""}>
                  {s.layout === "flow" ? `${k + 1}．` : "● "}
                  {b}
                </li>
              ))}
            </ul>
            {s.narration && <p className="mt-6 border-l-2 border-slate-300 pl-3 text-sm leading-relaxed text-slate-600">{s.narration}</p>}
            <div className="mt-auto flex items-end justify-between gap-4 pt-4 text-xs text-slate-500">
              <span className="break-all">{(s.sources ?? []).length > 0 && `${sourceHeading(s.section)}：${(s.sources ?? []).map(sourceLabel).join(" ／ ")}`}</span>
              <span className="shrink-0 tabular-nums">
                {i + 1} / {d.slides.length}
              </span>
            </div>
          </section>
        ))}
        {deckPublicSources(d.slides).length > 0 && (
          <section className="sheet bg-white p-[12mm] text-slate-900 shadow">
            <h2 className="text-2xl font-bold">出典の一覧</h2>
            <ul className="mt-4 flex list-disc flex-col gap-2 pl-6 text-sm break-all">
              {deckPublicSources(d.slides).map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
            <p className="mt-6 text-xs leading-relaxed text-slate-600">{PUBLIC_SOURCE_NOTE}</p>
          </section>
        )}
        <section className="sheet bg-white p-[12mm] text-slate-900 shadow">
          <h2 className="text-2xl font-bold">確認テスト</h2>
          <ol className="mt-4 flex flex-col gap-4">
            {d.quiz.map((q, i) => (
              <li key={i} className="break-inside-avoid">
                <p className="font-medium">
                  問{i + 1}．{q.question}
                </p>
                <ul className="mt-1 grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
                  {q.options.map((o, k) => (
                    <li key={k}>
                      {String.fromCharCode(65 + k)}．{o}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </section>
        <section className="sheet bg-white p-[12mm] text-slate-900 shadow">
          <h2 className="text-2xl font-bold">解答と解説</h2>
          <ol className="mt-4 flex flex-col gap-2 text-sm leading-relaxed">
            {d.quiz.map((q, i) => (
              <li key={i} className="break-inside-avoid">
                問{i + 1}　正解 {String.fromCharCode(65 + q.answer_index)}
                {q.explanation && `：${q.explanation}`}
              </li>
            ))}
          </ol>
        </section>
      </main>
    </div>
  );
}
