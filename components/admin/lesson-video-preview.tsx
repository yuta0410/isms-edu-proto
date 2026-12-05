"use client";

import { useDeferredValue, useMemo } from "react";
import dynamic from "next/dynamic";
import { Noto_Sans_JP } from "next/font/google";

import type { Course, SlideDeck } from "@/lib/types";

/**
 * 管理画面の動画プレビュー（V06）。教材の内容から、書き出さずにその場で動画として再生する（@remotion/player）。
 * Remotion は大きい（約340KB）ので、プレビューを開いたときだけ読み込む。
 * 音声はなく、長さはナレーションの文字数からの見積もり（実際の長さはナレーションを作ると決まる）。
 * 文字は Noto Sans JP（SIL OFL 1.1）。next/font がビルドのときにフォントを取り込み、アプリの中から配る
 * （画面を開いたときに Google Fonts へは通信しない）。動画の部品には setVideoFont でその名前を渡す。
 */
const notoSansJp = Noto_Sans_JP({ weight: ["400", "500", "700"], display: "swap", preload: false });

const LessonPreview = dynamic(
  () =>
    Promise.all([import("@/video/src/player/index"), import("@/video/src/theme")]).then(([m, theme]) => {
      theme.setVideoFont(notoSansJp.style.fontFamily);
      return m.LessonPreview;
    }),
  {
  ssr: false,
  loading: () => (
    <div className="flex aspect-video w-full items-center justify-center rounded-md bg-muted text-xs text-muted-foreground">
      プレビューを準備しています…
    </div>
  ),
  },
);

/** 教材（下書き・版の中身）を、動画の部品が読む形にする */
export function deckToCourse(deck: SlideDeck, id = "preview"): Course {
  return {
    id,
    title: deck.title || deck.keyword || "（タイトル未入力）",
    description: deck.description ?? "",
    estimated_minutes: deck.estimated_minutes ?? 10,
    keyword: deck.keyword,
    slides: deck.slides,
    quiz: deck.quiz,
  };
}

export function LessonVideoPreview({ deck, id }: { deck: SlideDeck; id?: string }) {
  // 入力のたびに作り直さないよう、入力が落ち着いてから反映する
  const deferred = useDeferredValue(deck);
  const course = useMemo(() => deckToCourse(deferred, id), [deferred, id]);
  return (
    <div className={notoSansJp.className}>
      <LessonPreview course={course} className="text-sm" />
    </div>
  );
}
