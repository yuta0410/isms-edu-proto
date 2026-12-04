import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

/**
 * 未ログインで /admin/* を開いたらログイン画面へ戻す（下見）。
 * ここではクッキーの有無だけを見る。セッションの有効性と所属の確認は
 * app/admin/layout.tsx（サーバー側）で行う。
 */
export function proxy(request: NextRequest) {
  if (!getSessionCookie(request)) {
    return NextResponse.redirect(new URL("/", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*"],
};
