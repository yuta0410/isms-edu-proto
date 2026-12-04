"use client";

import Link from "next/link";
import { Lock } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/lib/workspace";

/**
 * 会社の管理者専用画面のガード（証跡など、受講者個人の記録を含む画面）。
 * OEM は RLS の方針により受講者個人の記録を見ないため、案内だけを表示する。
 */
export function TenantOnly({ message, children }: { message: string; children: React.ReactNode }) {
  const { isOem } = useWorkspace();
  if (!isOem) return <>{children}</>;

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
      <Lock className="size-4 shrink-0 text-muted-foreground" />
      <div>
        <p className="font-heading text-sm font-semibold">この画面は各社の管理者だけが使えます</p>
        <p className="mt-1 text-sm text-muted-foreground">{message}</p>
      </div>
      <Link href="/admin/dashboard">
        <Button variant="outline">ホームへ戻る</Button>
      </Link>
    </div>
  );
}
