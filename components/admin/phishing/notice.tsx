import { Info } from "lucide-react";

import { RESULT_NOTICE } from "@/lib/phishing/content";

/** 管理画面の注意書き（結果を評価や処分の材料にしない） */
export function PhishingNotice() {
  return (
    <p role="note" data-testid="phishing-notice" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 px-4 py-3 text-sm">
      <Info className="mt-0.5 size-4 shrink-0 text-warning" />
      <span>{RESULT_NOTICE}</span>
    </p>
  );
}

export function PhishingHeader({ title, description, children }: { title: string; description: string; children?: React.ReactNode }) {
  return (
    <header className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b bg-card px-4 py-3 sm:px-6">
      <div>
        <h1 className="font-heading text-base font-semibold">{title}</h1>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {children}
    </header>
  );
}
