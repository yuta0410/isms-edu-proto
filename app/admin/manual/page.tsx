import { notFound } from "next/navigation";

import { ManualPlayer } from "@/components/manual/manual-player";
import { requireDalContext } from "@/lib/dal/context";
import { manualView } from "@/lib/manual/server";

/**
 * 操作マニュアル（管理画面）。運営は全17章、会社の管理者は第2部・第3部（第6〜17章）。
 * 公開範囲は環境変数 MANUAL_VISIBLE_ROLES（既定は運営だけ）。見せない章・立場は 404（?ch= を書き換えても見られない）
 */
export default async function AdminManualPage({ searchParams }: { searchParams: Promise<{ ch?: string | string[] }> }) {
  const ctx = await requireDalContext();
  const { ch } = await searchParams;
  const view = manualView(ctx.isOem ? "oem" : "tenant_admin", typeof ch === "string" ? ch : undefined);
  if (!view) notFound();
  return (
    <div className="min-h-screen">
      <header className="flex min-h-16 items-center border-b bg-card px-6 py-4">
        <div>
          <h1 className="font-heading text-base font-semibold">操作マニュアル</h1>
          <p className="text-xs text-muted-foreground">画面の使い方を、章ごとの動画で説明します</p>
        </div>
      </header>
      <div className="mx-auto max-w-6xl px-6 py-6">
        <ManualPlayer {...view} basePath="/admin/manual" />
      </div>
    </div>
  );
}
