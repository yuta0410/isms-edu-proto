import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { ManualPlayer } from "@/components/manual/manual-player";
import { requireLearner } from "@/lib/learner/session";
import { manualView } from "@/lib/manual/server";

/**
 * 操作マニュアル（受講者）。第3部（第13〜16章）だけ。
 * 公開範囲は環境変数 MANUAL_VISIBLE_ROLES に learner があるときだけ（既定は運営だけなので 404）
 */
export default async function LearnManualPage({ searchParams }: { searchParams: Promise<{ ch?: string | string[] }> }) {
  const ctx = await requireLearner();
  const { ch } = await searchParams;
  const view = manualView("learner", typeof ch === "string" ? ch : undefined);
  if (!view) notFound();
  return (
    <div className="min-h-screen bg-background">
      <header className="flex items-center justify-between gap-4 border-b px-4 py-4 sm:px-6">
        <div>
          <h1 className="font-heading text-base font-semibold">操作マニュアル</h1>
          <p className="text-xs text-muted-foreground">{ctx.tenantName}・受講画面の使い方</p>
        </div>
        <Link href="/learn" className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          受講画面へ戻る
        </Link>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <ManualPlayer {...view} basePath="/learn/manual" />
      </main>
    </div>
  );
}
