import type { Metadata } from "next";

import { SERVICE_NAME } from "@/lib/brand";

export const metadata: Metadata = {
  title: `セキュリティ訓練｜${SERVICE_NAME}`,
  // 訓練用リンク（URL に鍵を含む）を、外部への遷移時に Referer で漏らさない
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function TrainingLayout({ children }: { children: React.ReactNode }) {
  return children;
}
