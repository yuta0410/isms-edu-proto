import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "受講画面｜ISMS教育ツール",
  // 受講リンク（URL に鍵を含む）を、外部への遷移時に Referer で漏らさない
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function LearnLayout({ children }: { children: React.ReactNode }) {
  return children;
}
