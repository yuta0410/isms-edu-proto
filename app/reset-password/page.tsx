"use client";

import { Suspense, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";

const MIN_LENGTH = 12;

/**
 * 新しいパスワードの設定。パスワード再設定メールと、招待メール（初回の設定）の両方から来る。
 * リンクの token を Better Auth の reset-password に渡す。
 */
export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPasswordForm />
    </Suspense>
  );
}

function ResetPasswordForm() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get("token");
  const linkError = params.get("error");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!token || linkError) {
    return (
      <AuthCard title="リンクが無効です" description="有効期限が切れたか、すでに使われたリンクです。">
        <Link href="/forgot-password" className="text-sm text-primary underline-offset-4 hover:underline">
          再設定メールをもう一度送る
        </Link>
      </AuthCard>
    );
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const password = String(form.get("password") ?? "");
    const confirm = String(form.get("confirm") ?? "");
    if (password.length < MIN_LENGTH) return setError(`パスワードは${MIN_LENGTH}文字以上にしてください。`);
    if (password !== confirm) return setError("確認用のパスワードが一致しません。");
    setError(null);
    startTransition(async () => {
      const { error } = await authClient.resetPassword({ newPassword: password, token: token! });
      if (error) {
        setError("設定できませんでした。リンクの有効期限が切れている可能性があります。");
        return;
      }
      router.replace("/?reset=1");
    });
  }

  return (
    <AuthCard title="新しいパスワードの設定" description={`${MIN_LENGTH}文字以上で設定してください。`}>
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <label htmlFor="password" className="text-xs font-medium text-muted-foreground">
          新しいパスワード
        </label>
        <Input id="password" name="password" type="password" required minLength={MIN_LENGTH} autoComplete="new-password" />
        <label htmlFor="confirm" className="text-xs font-medium text-muted-foreground">
          新しいパスワード（確認）
        </label>
        <Input id="confirm" name="confirm" type="password" required autoComplete="new-password" />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={pending}>
          {pending ? "設定しています…" : "パスワードを設定する"}
        </Button>
      </form>
    </AuthCard>
  );
}
