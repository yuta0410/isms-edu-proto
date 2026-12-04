"use client";

import { useState, useTransition } from "react";
import Link from "next/link";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";

/** パスワード再設定の依頼。登録の有無にかかわらず同じ案内を出す（アドレスの存在を漏らさない） */
export default function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "").trim();
    setError(null);
    startTransition(async () => {
      const { error } = await authClient.requestPasswordReset({ email, redirectTo: "/reset-password" });
      if (error && error.status === 429) {
        setError("試行回数が多すぎます。しばらく待ってからお試しください。");
        return;
      }
      setSent(true);
    });
  }

  return (
    <AuthCard
      title="パスワードの再設定"
      description="登録済みのメールアドレスに、再設定用のリンクをお送りします。"
    >
      {sent ? (
        <div className="flex flex-col gap-4 text-sm">
          <p>
            入力されたアドレスが登録されていれば、再設定用のメールを送りました。リンクの有効期限は60分です。
          </p>
          <Link href="/" className="text-primary underline-offset-4 hover:underline">
            ログイン画面に戻る
          </Link>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <label htmlFor="email" className="text-xs font-medium text-muted-foreground">
            メールアドレス
          </label>
          <Input id="email" name="email" type="email" required autoComplete="email" />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={pending}>
            {pending ? "送信しています…" : "再設定メールを送る"}
          </Button>
          <Link href="/" className="text-center text-xs text-muted-foreground underline-offset-4 hover:underline">
            ログイン画面に戻る
          </Link>
        </form>
      )}
    </AuthCard>
  );
}
