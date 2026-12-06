"use client";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";

/** 画面の表示中に問題が起きたとき。詳しい内容は画面に出さない（サーバーの記録に残る） */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <AuthCard
      title="問題が起きました"
      description="画面を表示できませんでした。少し待ってから、もう一度お試しください。"
      mascot="face-surprised"
    >
      {/* test:empty はこの印でエラー画面を見分ける */}
      <span data-testid="error-page" hidden />
      <Button className="w-full" onClick={() => reset()}>
        もう一度表示する
      </Button>
    </AuthCard>
  );
}
