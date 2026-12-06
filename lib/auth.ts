/**
 * 認証（Better Auth）。管理者だけがメール＋パスワードでログインする。
 *
 * - 新規登録は閉じる（disableSignUp）。アカウントは運営・テナント管理者の招待でだけ作る
 * - ユーザー・セッションは auth スキーマ（db/migrations/0000）。ID は uuid
 * - パスワード再設定メールは Resend で送る（lib/email）
 * - ログイン後の「どのテナント／パートナーとして使うか」は memberships で決める（lib/session.ts）
 *
 * - ログインの回数制限（T23）：同じ接続元から、ログインは1分に5回、再設定メールの依頼は10分に3回まで。
 *   記録はサーバーのメモリ上（本番の Vercel では、同時に動く複数のサーバーの間で共有されない）
 * - ログインに成功したら監査ログ（audit_events）に記録する（lib/dal/audit.ts）
 * - 停止中の会社の管理者はログインできない（セッションを作る前に断る。0020 の app.login_blocked）
 *
 * 必要な環境変数：BETTER_AUTH_SECRET。URL は lib/app-url.ts（Vercel では環境ごとの URL を自動で使う）
 */
import "server-only";

import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";

import { appBaseUrl, trustedOrigins } from "@/lib/app-url";
import { recordLogin } from "@/lib/dal/audit";
import { isLoginBlocked } from "@/lib/dal/tenant-admin";
import { getAuthDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { sendMail } from "@/lib/email/send";
import { passwordResetMail } from "@/lib/email/templates";
import { SERVICE_NAME } from "@/lib/brand";

const RESET_TOKEN_SECONDS = 60 * 60;

export const auth = betterAuth({
  appName: SERVICE_NAME,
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
      rateLimits: schema.rateLimits,
    },
  }),
  advanced: {
    database: { generateId: "uuid" },
    // 接続元の IP は Vercel が付け直す x-real-ip を使う（利用者が送った値は上書きされる）
    ipAddress: { ipAddressHeaders: ["x-real-ip", "x-forwarded-for"] },
  },
  rateLimit: {
    // 既定（本番だけ有効）のまま。開発中は無効。
    // 回数は DB（auth.rate_limits）で数える：本番は複数のサーバーが同時に動き、メモリでは共有されないため
    storage: "database",
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/request-password-reset": { window: 600, max: 3 },
      "/reset-password": { window: 600, max: 5 },
    },
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          if (await isLoginBlocked(session.userId)) {
            throw new APIError("FORBIDDEN", { message: "TENANT_SUSPENDED" });
          }
        },
        after: async (session) => {
          await recordLogin({ userId: session.userId, ipAddress: session.ipAddress, userAgent: session.userAgent });
        },
      },
    },
  },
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
