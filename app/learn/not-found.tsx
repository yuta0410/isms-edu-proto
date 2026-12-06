import Link from "next/link";

import { AuthCard } from "@/components/auth-card";
import { Button } from "@/components/ui/button";

export default function LearnNotFound() {
  return (
    <AuthCard
      title="教材が見つかりません"
      mascot="face-surprised"
      description="この教材は、あなたに配信されていないか、公開が終了しています。"
    >
      <Link href="/learn">
        <Button className="w-full">受講する教材の一覧へ</Button>
      </Link>
    </AuthCard>
  );
}
