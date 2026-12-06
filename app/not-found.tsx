import Link from "next/link";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";

/** ページが見つからないとき（404）。受講者の教材は app/learn/not-found.tsx */
export default function NotFound() {
  return (
    <AuthCard
      title="ページが見つかりません"
      description="URL が間違っているか、このページを見る権限がありません。"
      mascot="face-surprised"
    >
      <Link href="/">
        <Button className="w-full">トップへ戻る</Button>
      </Link>
    </AuthCard>
  );
}
