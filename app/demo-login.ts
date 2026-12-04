"use server";

import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { DEMO_ACCOUNTS, isDemoMode } from "@/lib/demo/accounts";

/**
 * デモ用アカウントでログインする（サーバーアクション）。
 * デモモードでなければ何もしない。パスワードはサーバー側の環境変数から読み、
 * Better Auth の通常のログイン（メール＋パスワード）を通す。
 */
export async function demoSignIn(key: string): Promise<{ error: string }> {
  if (!isDemoMode()) return { error: "デモ用ログインは無効です" };
  const account = DEMO_ACCOUNTS.find((a) => a.key === key);
  const password = process.env.DEMO_ACCOUNT_PASSWORD;
  if (!account || !password) return { error: "デモ用アカウントが設定されていません" };
  try {
    await auth.api.signInEmail({
      body: { email: account.email, password },
      headers: await headers(),
    });
  } catch (e) {
    if (e instanceof APIError) return { error: "デモ用アカウントでログインできませんでした（未作成の可能性があります）" };
    throw e;
  }
  redirect("/admin/dashboard");
}
