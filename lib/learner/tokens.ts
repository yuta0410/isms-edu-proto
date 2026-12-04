/**
 * 受講者のログインリンク・ログイン状態の「鍵」。256ビットの乱数を URL に使える形で作り、
 * DB には SHA-256 のハッシュ値だけを渡す（db/migrations/0002_learner_auth.sql）。
 */
import { createHash, randomBytes } from "node:crypto";

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function newToken(): { raw: string; hash: string } {
  const raw = randomBytes(32).toString("base64url");
  return { raw, hash: hashToken(raw) };
}

/** URL・Cookie から来た値が鍵の形をしているか（DB に問い合わせる前のふるい） */
export function isTokenShape(raw: unknown): raw is string {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{43}$/.test(raw);
}

export { LEARNER_COOKIE, LEARNER_SESSION_DAYS, learnerCookieOptions } from "./cookie";
