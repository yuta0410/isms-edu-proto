import { notFound } from "next/navigation";

import { TrainingReveal } from "@/components/phishing/training-reveal";
import { openTraining } from "@/lib/dal/phishing";

// 報告用リンクの先：報告のお礼と、種明かしの学習ページ（入力欄は置かない）
export const dynamic = "force-dynamic";

export default async function TrainingReportPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const page = await openTraining(token, "view");
  if (!page) notFound();
  return <TrainingReveal page={page} token={token} kind="report_link" />;
}
