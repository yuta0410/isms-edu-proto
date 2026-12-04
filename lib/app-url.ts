/**
 * アプリの公開 URL（招待・パスワード再設定などメール内のリンクと、認証の基準 URL）。
 *
 * 優先順：
 * 1. APP_BASE_URL（明示。独自ドメインを使うときなど）
 * 2. BETTER_AUTH_URL（手元の開発用。.env.local で http://localhost:3000）
 * 3. Vercel が自動で渡す値：本番は VERCEL_PROJECT_PRODUCTION_URL、
 *    Preview はブランチの URL（VERCEL_BRANCH_URL）、なければその配備の URL（VERCEL_URL）
 * 4. http://localhost:3000
 */
type Env = Record<string, string | undefined>;

const withScheme = (host: string) => (/^https?:\/\//.test(host) ? host : `https://${host}`);

export function appBaseUrl(env: Env = process.env): string {
  const explicit = env.APP_BASE_URL || env.BETTER_AUTH_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  const host =
    env.VERCEL_ENV === "production"
      ? env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL
      : env.VERCEL_BRANCH_URL || env.VERCEL_URL;
  if (host) return withScheme(host).replace(/\/$/, "");
  return "http://localhost:3000";
}

/**
 * ログインなどのリクエストを受け付ける送信元。Vercel では同じ配備が複数の URL
 * （配備ごと・ブランチ・本番ドメイン）で開けるため、すべて許可する。
 */
export function trustedOrigins(env: Env = process.env): string[] {
  const hosts = [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL].filter(
    (h): h is string => Boolean(h),
  );
  return [...new Set([appBaseUrl(env), ...hosts.map(withScheme)])];
}
