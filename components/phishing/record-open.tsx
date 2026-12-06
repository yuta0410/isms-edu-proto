"use client";

import { useEffect, useRef } from "react";

import { recordTrainingAction } from "@/app/c/actions";

/** 表示した後に1回だけ、開いた（または報告用リンクを押した）ことを記録する。画面には何も出さない */
export function RecordOpen({ token, kind }: { token: string; kind: "click" | "report_link" }) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    void recordTrainingAction(token, kind);
  }, [token, kind]);
  return null;
}
