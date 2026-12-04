import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

import { LEARNER_COOKIE, learnerCookieOptions } from "@/lib/learner/cookie";

/**
 * /admin/*：未ログインならログイン画面へ戻す（下見。クッキーの有無だけを見る）。
 *   セッションの有効性と所属の確認は app/admin/layout.tsx（サーバー側）で行う。
 * /learn/*：受講者のログイン状態の Cookie を、画面を開くたび（GET）に30日延ばす。
 *   POST（受講開始・ログアウト）では触らない（サーバーアクションが置く・消す Cookie とぶつけない）。
 *   有効かどうかの確認と DB 側の期限の延長は lib/learner/session.ts で行う。
 */
export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/learn")) {
    const res = NextResponse.next();
    const raw = request.cookies.get(LEARNER_COOKIE)?.value;
    if (raw && request.method === "GET") res.cookies.set(LEARNER_COOKIE, raw, learnerCookieOptions());
    return res;
  }
  if (!getSessionCookie(request)) {
    return NextResponse.redirect(new URL("/", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*", "/learn/:path*"],
};
