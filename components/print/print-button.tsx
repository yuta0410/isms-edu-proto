"use client";

import { Printer } from "lucide-react";

import { Button } from "@/components/ui/button";

/** ブラウザの印刷画面を開く（送り先で「PDF に保存」を選ぶと PDF になる） */
export function PrintButton() {
  return (
    <Button onClick={() => window.print()} className="gap-2">
      <Printer className="size-4" />
      印刷・PDF に保存
    </Button>
  );
}
