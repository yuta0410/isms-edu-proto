/**
 * 定期実行（Vercel Schedules の path 指定）の呼び出しを確かめる。
 * CRON_SECRET（16文字以上）を Authorization: Bearer で送った呼び出しだけを受け付ける。
 * 未設定なら null（だれも呼べない）。
 */
import "server-only";

import { timingSafeEqual } from "node:crypto";

export function cronAuthorized(request: Request): boolean | null {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return null;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
