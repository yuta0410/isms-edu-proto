/** 認証（Better Auth）のブラウザ側クライアント。ログイン・ログアウト・パスワード再設定で使う。 */
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();
