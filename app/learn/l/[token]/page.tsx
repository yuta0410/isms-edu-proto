import { sql } from "drizzle-orm";

import { AuthCard } from "@/components/auth-card";
import { RequestLinkForm } from "@/components/learn/request-link-form";
import { Button } from "@/components/ui/button";
import { withDbContext } from "@/lib/db";
import { hashToken, isTokenShape } from "@/lib/learner/tokens";

import { redeemLinkAction } from "../../actions";

type Peek = { state: "valid" | "used" | "expired" | "invalid"; member_name: string | null; tenant_name: string; course_title: string | null };

/**
 * 受講リンクを開いたときの画面。ここ（GET）では使用済みにしない。
 * メールのセキュリティ機能がリンクを先に自動で開いても、受講者は「受講を始める」（POST）で入れる。
 */
export default async function LearnerLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const peek = isTokenShape(token)
    ? (
        await withDbContext({}, (tx) =>
          tx.execute<Peek>(sql`select * from app.peek_learner_link(${hashToken(token)})`),
        )
      ).rows[0]
    : undefined;

  if (peek?.state === "valid") {
    return (
      <AuthCard title={`${peek.member_name} 様`} description={`${peek.tenant_name} の情報セキュリティ教育`}>
        <form action={redeemLinkAction} className="flex flex-col gap-4">
          <input type="hidden" name="token" value={token} />
          {peek.course_title && (
            <p className="text-sm">
              受講する教材：<strong>{peek.course_title}</strong>
            </p>
          )}
          <Button type="submit" size="lg" className="h-12">
            受講を始める
          </Button>
          <p className="text-xs text-muted-foreground">
            このリンクは1回だけ使えます。一度始めると、この端末では30日間ログインしたままになります。
            {peek.member_name} 様ご本人でない場合は、このページを閉じてください。
          </p>
        </form>
      </AuthCard>
    );
  }

  const message =
    peek?.state === "used"
      ? "この受講リンクはすでに使われています。"
      : peek?.state === "expired"
        ? "この受講リンクは有効期限が切れています。"
        : "この受講リンクは使えません。";
  return (
    <AuthCard title={message} description="メールアドレスを入力すると、新しい受講リンクが届きます。">
      <RequestLinkForm />
    </AuthCard>
  );
}
