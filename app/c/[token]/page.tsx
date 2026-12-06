import { notFound } from "next/navigation";

import { TrainingReveal } from "@/components/phishing/training-reveal";
import { openTraining } from "@/lib/dal/phishing";

// 訓練用リンクの先：すぐに種明かしの学習ページを出す（入力欄は置かない）。記録は表示の後にブラウザから
export const dynamic = "force-dynamic";

export default async function TrainingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const page = await openTraining(token, "view");
  if (!page) notFound();
  return <TrainingReveal page={page} token={token} kind="click" />;
}
