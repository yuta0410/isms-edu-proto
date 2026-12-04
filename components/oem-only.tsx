"use client";

import Link from "next/link";
import { Lock } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/lib/workspace";

/**
 * OEM（監査事業者）専用画面のガード。テナント管理者が URL を直接開いても
 * 中身（他社の契約・提案情報）は描画せず、権限なしの案内だけを表示する。
 */
export function OemOnly({ children }: { children: React.ReactNode }) {
  const { isOem } = useWorkspace();
  if (isOem) return <>{children}</>;

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <Lock className="size-4 shrink-0 text-muted-foreground" />
      <div>
        <p className="font-heading text-sm font-semibold">
          この画面を表示する権限がありません
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          監査事業者（OEM管理者）専用の画面です。
        </p>
      </div>
      <Link href="/admin/dashboard">
        <Button variant="outline">ホームへ戻る</Button>
      </Link>
    </div>
  );
}
