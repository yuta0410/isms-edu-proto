"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ShieldCheck,
  Briefcase,
  Building2,
  ChevronRight,
  LogIn,
  KeyRound,
  User,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { demoSignIn } from "@/app/demo-login";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import { SERVICE_NAME } from "@/lib/brand";

export interface DemoButton {
  key: string;
  label: string;
  sub: string;
}

// デモ用ボタンの見た目（アカウントの中身はサーバー側の lib/demo/accounts.ts）
const DEMO_STYLE: Record<string, { icon: typeof Briefcase; tint: string }> = {
  oem: { icon: Briefcase, tint: "bg-primary/10 text-primary" },
  "smart-flow": { icon: Building2, tint: "bg-primary/10 text-primary" },
  chiyoda: { icon: Building2, tint: "bg-success/10 text-success" },
};

export function LoginForm({
  demoAccounts,
  brand,
}: {
  demoAccounts: DemoButton[];
  /** 見出しの下に出すブランド名（デモ環境だけ。本番はログイン前にパートナーが分からないため出さない） */
  brand: string | null;
}) {
  const router = useRouter();
  const justReset = useSearchParams().get("reset") === "1";
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    setError(null);
    startTransition(async () => {
      const { error } = await authClient.signIn.email({ email, password });
      if (error) {
        setError(
          error.status === 429
            ? "試行回数が多すぎます。しばらく待ってからお試しください。"
            : error.status === 403 && error.message === "TENANT_SUSPENDED"
              ? "ご利用の会社は現在停止中のため、ログインできません。運営事務局にお問い合わせください。"
              : "メールアドレスまたはパスワードが正しくありません。",
        );
        return;
      }
      router.push("/admin/dashboard");
      router.refresh();
    });
  }

  function quickLogin(key: string) {
    setError(null);
    startTransition(async () => {
      const res = await demoSignIn(key);
      if (res?.error) setError(res.error);
    });
  }

  return (
    <main className="flex min-h-screen flex-1 flex-col items-center justify-center bg-muted/30 px-4 py-6">
      <div className="flex w-full max-w-md flex-col gap-6">
        {/* Logo + heading */}
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="flex size-12 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <ShieldCheck className="size-7" />
          </span>
          <div>
            <h1 className="font-heading text-xl font-semibold">
              {SERVICE_NAME} ログイン
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {brand ? `${brand} 管理コンソール` : "管理コンソール"}
            </p>
          </div>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>管理者ログイン</CardTitle>
            <CardDescription>
              招待メールで設定したメールアドレスとパスワードを入力してください。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={onSubmit}
              className="flex flex-col gap-4"
            >
              <div className="flex flex-col gap-2">
                <label
                  htmlFor="login-id"
                  className="flex items-center gap-2 text-xs font-medium text-muted-foreground"
                >
                  <User className="size-3.5" />
                  メールアドレス
                </label>
                <Input
                  id="login-id"
                  name="email"
                  type="email"
                  required
                  autoComplete="username"
                  placeholder="admin@example.co.jp"
                />
              </div>
              <div className="flex flex-col gap-2">
                <label
                  htmlFor="login-password"
                  className="flex items-center gap-2 text-xs font-medium text-muted-foreground"
                >
                  <KeyRound className="size-3.5" />
                  パスワード
                </label>
                <Input
                  id="login-password"
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                />
              </div>
              {justReset && !error && (
                <p role="status" className="text-sm text-success">
                  パスワードを設定しました。新しいパスワードでログインしてください。
                </p>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" className="w-full gap-2" disabled={pending}>
                <LogIn className="size-4" />
                {pending ? "確認しています…" : "ログイン"}
              </Button>
              <Link
                href="/forgot-password"
                className="text-center text-xs text-muted-foreground underline-offset-4 hover:underline"
              >
                パスワードを忘れた場合
              </Link>
            </form>
          </CardContent>

          {/* デモ用ログイン（NEXT_PUBLIC_DEMO_MODE=true のときだけ） */}
          {demoAccounts.length > 0 && (
          <CardFooter className="flex-col items-stretch gap-4 border-t">
            <p className="text-sm font-medium">
              💡 デモ用：テストアカウントでログイン
            </p>
            <div className="flex flex-col gap-2">
              {demoAccounts.map((a) => {
                const style = DEMO_STYLE[a.key] ?? DEMO_STYLE.oem;
                const Icon = style.icon;
                return (
                  <button
                    key={a.key}
                    type="button"
                    disabled={pending}
                    onClick={() => quickLogin(a.key)}
                    className="group flex items-center gap-4 rounded-lg border bg-card px-4 py-2 text-left transition-colors hover:border-primary/40 hover:bg-muted/50 disabled:opacity-60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-lg",
                        style.tint,
                      )}
                    >
                      <Icon className="size-4" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-sm leading-snug font-medium">
                        {a.label}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {a.sub}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </button>
                );
              })}
            </div>
          </CardFooter>
          )}
        </Card>

        <p className="text-center text-xs leading-relaxed text-muted-foreground">
          ※一般受講者（社員）の方は、管理者から案内された専用URL（マジックリンク）から直接アクセスしてください。
        </p>
      </div>
    </main>
  );
}
