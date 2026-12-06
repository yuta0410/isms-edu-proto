import { CheckCircle2, ShieldCheck } from "lucide-react";

import { RecordOpen } from "@/components/phishing/record-open";
import type { TrainingPage } from "@/lib/dal/phishing";
import { DEFAULT_HINTS, RESPONSE_STEPS, trainingSenderName } from "@/lib/phishing/content";

/**
 * 種明かしの学習ページ（訓練用リンク・報告用リンクの先。ログインなし）。
 * 入力欄（form・input・textarea・select）は置かない。受講者の名前・アドレスも出さない
 */
export function TrainingReveal({ page, token, kind }: { page: TrainingPage; token: string; kind: "click" | "report_link" }) {
  const hints = page.hints.length > 0 ? page.hints : DEFAULT_HINTS[page.senderKind] ?? [];
  const reported = kind === "report_link";
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 px-4 py-8 sm:py-12" data-testid="training-reveal">
      <RecordOpen token={token} kind={kind} />
      <header className="flex flex-col items-start gap-3">
        <span className="flex size-11 items-center justify-center rounded-md bg-primary text-primary-foreground">
          {reported ? <CheckCircle2 className="size-6" /> : <ShieldCheck className="size-6" />}
        </span>
        <h1 className="font-heading text-2xl leading-snug font-bold">
          {reported ? "報告ありがとうございます。" : ""}これは{page.tenantName}のセキュリティ訓練メールでした
        </h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {reported
            ? "不審なメールに気づいて報告できたのは、とても大切な行動です。このメールは、気づく力を育てるための訓練でした。"
            : "安心してください。このページでは何も入力する必要はなく、情報は送られていません。この訓練は、あなたを試したり評価したりするためのものではなく、不審なメールに気づく力を育てるためのものです。"}
        </p>
      </header>

      <section className="rounded-md border bg-card p-4 text-sm" aria-label="届いたメール">
        <p className="text-xs text-muted-foreground">届いた訓練メール</p>
        <p className="mt-1">差出人：{trainingSenderName(page.senderName)}</p>
        <p>件名：{page.subject}</p>
        <p className="mt-1 text-xs text-muted-foreground">テーマ：{page.theme}</p>
      </section>

      <section className="flex flex-col gap-2" aria-label="見分けるポイント">
        <h2 className="font-heading text-lg font-semibold">このメールの見分けるポイント</h2>
        <ul className="flex flex-col gap-2">
          {hints.map((h) => (
            <li key={h} className="flex gap-2 rounded-md border px-3 py-2 text-sm leading-relaxed">
              <span aria-hidden className="text-primary">●</span>
              {h}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2" aria-label="対処法">
        <h2 className="font-heading text-lg font-semibold">本物の不審なメールが届いたら</h2>
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm leading-relaxed">
          {RESPONSE_STEPS.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        {page.reportGuide && (
          <p className="mt-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm leading-relaxed">
            <span className="font-medium">報告の窓口：</span>
            {page.reportGuide}
          </p>
        )}
      </section>

      <p className="text-xs text-muted-foreground">このページは閉じてかまいません。</p>
    </main>
  );
}
