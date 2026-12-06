import { redirect } from "next/navigation";

import { AuthCard } from "@/components/auth-card";
import { RequestLinkForm } from "@/components/learn/request-link-form";
import { Button } from "@/components/ui/button";
import { isDemoMode } from "@/lib/demo/accounts";
import { getLearnerContext } from "@/lib/learner/session";

import { demoLearnerAction } from "../actions";

export default async function LearnLoginPage({ searchParams }: { searchParams: Promise<{ demo?: string }> }) {
  if (await getLearnerContext()) redirect("/learn");
  const { demo } = await searchParams;
  return (
    <AuthCard
      title="受講者の方へ"
      mascot="welcome"
      description="受講は、メールなどで届いた受講リンクから始めます。リンクの期限が切れた・見つからない場合は、メールアドレスを入力すると新しいリンクが届きます。"
    >
      <div className="flex flex-col gap-6">
        <RequestLinkForm />
        {isDemoMode() && (
          <form action={demoLearnerAction} className="flex flex-col gap-2 border-t pt-4">
            <p className="text-xs text-muted-foreground">デモ環境：受講者の画面を確認できます。</p>
            <Button type="submit" variant="outline">
              デモの受講者（スマートフロー）として入る
            </Button>
            {demo === "missing" && (
              <p role="alert" className="text-sm text-destructive">
                デモ用のデータが見つかりません（npm run ops:demo-accounts を実行してください）
              </p>
            )}
          </form>
        )}
      </div>
    </AuthCard>
  );
}
