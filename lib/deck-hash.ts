/**
 * 承認時に確定する教材の中身のハッシュ値（SHA-256。スライドとクイズの JSON）。
 * アプリ（lib/dal/courses.ts）と運営スクリプト（scripts/ops/standard-courses.ts）で同じ計算を使う。
 */
import { createHash } from "node:crypto";

import type { SlideDeck } from "@/lib/types";

export function deckSha256(deck: Pick<SlideDeck, "slides" | "quiz">): string {
  const body = JSON.stringify({ slides: deck.slides, quiz: deck.quiz });
  return createHash("sha256").update(body, "utf8").digest("hex");
}
