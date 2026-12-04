import { FlaskConical } from "lucide-react";

import { Badge } from "@/components/ui/badge";

/** デモ用データで動いている画面・区画の目印（D2：OEM 専用画面は残し、デモであることを明示する） */
export function DemoDataBadge() {
  return (
    <Badge variant="warning" className="gap-1">
      <FlaskConical className="size-3" />
      デモ用データ
    </Badge>
  );
}

/** 見出しの下などに置く説明。何が保存されないかを書く */
export function DemoDataNote({ children }: { children: React.ReactNode }) {
  return (
    <div role="note" className="mb-6 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 px-4 py-2 text-sm">
      <FlaskConical className="mt-0.5 size-4 shrink-0 text-warning" />
      <p>
        <span className="font-medium">デモ用データです。</span>
        {children}
      </p>
    </div>
  );
}
