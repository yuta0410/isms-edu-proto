"use server";

import { openTraining } from "@/lib/dal/phishing";

/**
 * 訓練用リンクを開いた・報告用リンクを押したの記録（ログインなし）。
 * ページを表示した後にブラウザから呼ぶ（メールのリンクを自動で確かめる仕組みが開いただけでは記録しないため）
 */
export async function recordTrainingAction(raw: unknown, kind: unknown): Promise<void> {
  if (typeof raw !== "string" || (kind !== "click" && kind !== "report_link")) return;
  try {
    await openTraining(raw, kind);
  } catch (e) {
    console.error("[phishing] 記録に失敗", e instanceof Error ? e.name : "unknown");
  }
}
