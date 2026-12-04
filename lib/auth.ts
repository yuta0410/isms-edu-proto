/**
 * 認証（Better Auth）。管理者だけがメール＋パスワードでログインする。
 *
 * - 新規登録は閉じる（disableSignUp）。アカウントは運営・テナント管理者の招待でだけ作る
 * - ユーザー・セッションは auth スキーマ（db/migrations/0000）。ID は uuid
 * - パスワード再設定メールは Resend で送る（lib/email）
 * - ログイン後の「どのテナント／パートナーとして使うか」は memberships で決める（lib/session.ts）
 *
 * 必要な環境変数：BETTER_AUTH_SECRET。URL は lib/app-url.ts（Vercel では環境ごとの URL を自動で使う）
 */
import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";

import { appBaseUrl, trustedOrigins } from "@/lib/app-url";
import { getAuthDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { sendMail } from "@/lib/email/send";
import { passwordResetMail } from "@/lib/email/templates";

const RESET_TOKEN_SECONDS = 60 * 60;

export const auth = betterAuth({
  appName: "ISMS教育ツール",
  baseURL: appBaseUrl(),
  trustedOrigins: trustedOrigins(),
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(getAuthDb(), {
    provider: "pg",
    usePlural: true,
    schema: {
      users: schema.users,
      sessions: schema.sessions,
      accounts: schema.accounts,
      verifications: schema.verifications,
    },
  }),
  advanced: { database: { generateId: "uuid" } },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 12,
    resetPasswordTokenExpiresIn: RESET_TOKEN_SECONDS,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await sendMail(passwordResetMail(user.email, url, RESET_TOKEN_SECONDS / 60));
    },
  },
  session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
  plugins: [nextCookies()],
});

export type AuthSession = typeof auth.$Infer.Session;
