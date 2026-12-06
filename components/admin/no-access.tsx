"use client";

import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

/** ログインはできたが、管理画面を使える所属がないとき */
export function NoAccess({ email, suspended }: { email: string; suspended?: boolean }) {
  const router = useRouter();
  return (
    <main className="flex min-h-screen flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="font-heading text-base font-semibold">{suspended ? "ご利用の会社は停止中です" : "管理画面を使う権限がありません"}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        {suspended
          ? "会社のご利用が停止されているため、管理画面を使えません。運営事務局にお問い合わせください。"
          : `${email} には、有効な会社またはパートナーの所属がありません。招待した担当者にお問い合わせください。`}
      </p>
      <Button
        variant="outline"
        onClick={async () => {
          await authClient.signOut();
          router.replace("/");
          router.refresh();
        }}
      >
        ログアウト
      </Button>
    </main>
  );
}
