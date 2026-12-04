import "server-only";

import { cookies } from "next/headers";
import { sql } from "drizzle-orm";

import { withDbContext } from "@/lib/db";

import { hashToken, LEARNER_COOKIE, learnerCookieOptions, newToken } from "./tokens";

/**
 * リンクを使用済みにしてログイン状態を作り、Cookie を置く（サーバーアクションの中でだけ呼ぶ）。
 * 使えないリンクなら null。使えたら配信ID（配信に紐づかないリンクは空文字）。
 */
export async function redeemLinkAndSetCookie(rawLinkToken: string): Promise<string | null> {
  const session = newToken();
  const { rows } = await withDbContext({}, (tx) =>
    tx.execute<{ delivery_id: string | null }>(
      sql`select delivery_id from app.redeem_learner_link(${hashToken(rawLinkToken)}, ${session.hash})`,
    ),
  );
  if (!rows[0]) return null;
  (await cookies()).set(LEARNER_COOKIE, session.raw, learnerCookieOptions());
  return rows[0].delivery_id ?? "";
}
