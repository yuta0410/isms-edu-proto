"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  ListChecks,
  RotateCcw,
  Send,
  Award,
  Printer,
  X,
  Clock,
  CheckCircle2,
  Loader2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { SlideBody } from "@/components/slide-body";
import { recordSlideAction, submitQuizAction } from "@/app/learn/actions";
import type { MyProgress, QuizResult } from "@/lib/dal/learner";
import type { VideoInfo } from "@/lib/dal/videos";
import { VideoLesson } from "@/components/learn/video-lesson";
import { deckSourceList } from "@/lib/sources";
import { passRateText } from "@/lib/deck-rules";
import { DEMO_MODE } from "@/lib/demo/mode";
import type { Course } from "@/lib/types";
import { Mascot } from "@/components/mascot";

/** 「株式会社」などを除いた短い社名（ロゴの代わりのマーク・印影に使う） */
function shortName(name: string): string {
  return name.replace(/株式会社|有限会社|合同会社/g, "").trim() || name;
}

function formatJpDate(d: Date): string {
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatClock(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

type Phase = "slides" | "quiz" | "done";

/**
 * 受講画面（スライド → 確認テスト → 修了）。教材と進み具合は呼び出し側（app/learn/courses/[deliveryId]）が
 * DB から読み込んで渡す。スライドを移るたびに閲覧と滞在秒数を記録し、テストはサーバーで採点する（T08）。
 * 動画で受講する配信（V07）では、スライドの代わりに動画を再生し、最後まで見たらテストに進む。
 */
export function CoursePlayer({
  course,
  deliveryId,
  progress,
  learnerName,
  issuerName,
  homeHref,
  video = null,
}: {
  course: Course;
  deliveryId: string;
  progress: MyProgress;
  learnerName: string;
  issuerName: string;
  homeHref: string;
  /** 動画で受講する配信のときの動画（V07） */
  video?: VideoInfo | null;
}) {
  const n = course.slides.length;
  const [phase, setPhase] = useState<Phase>(progress.status === "completed" ? "done" : "slides");
  // 続きから：記録済みの最後のスライドの次から開く（記録はスライドを離れるときに送る）
  const [current, setCurrent] = useState(() => Math.min(progress.lastSlideIndex + 1, n) - 1);
  const [viewed, setViewed] = useState<Set<number>>(() => new Set(progress.viewed));
  const [completedAt, setCompletedAt] = useState<string | null>(progress.completedAt);
  const [scoreRate, setScoreRate] = useState<number | null>(progress.status === "completed" ? progress.scoreRate : null);
  // 画面を開いた時点で修了済みか（合格するとサーバー側で再描画され progress.status が変わるため、最初の値を覚えておく）
  const [completedOnOpen] = useState(progress.status === "completed");
  const [saveError, setSaveError] = useState<string | null>(
    progress.open ? null : "この配信は受付を終了しているため、閲覧やテストの結果は記録されません",
  );
  const [movingToQuiz, setMovingToQuiz] = useState(false);
  const [sessionSec, setSessionSec] = useState(0); // この画面を開いてからの学習時間（表示用）
  const enteredAt = useRef<number>(0);

  // スライド受講中は経過時間を表示する
  useEffect(() => {
    if (phase !== "slides") return;
    enteredAt.current = Date.now();
    const t = setInterval(() => setSessionSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  /** 今のスライドの閲覧と滞在秒数を記録する（1始まりの番号） */
  function record(index: number): Promise<boolean> {
    const sec = Math.round((Date.now() - enteredAt.current) / 1000);
    enteredAt.current = Date.now();
    setViewed((prev) => new Set(prev).add(index + 1)); // 画面上はすぐ「見た」にする（テストの前にサーバーでも確かめる）
    if (!progress.open) return Promise.resolve(false);
    return recordSlideAction(deliveryId, index + 1, sec).then((r) => {
      if (!r.ok) setSaveError(r.error);
      return r.ok;
    });
  }

  if (phase === "quiz") {
    return (
      <QuizView
        course={course}
        deliveryId={deliveryId}
        canSubmit={progress.open}
        passRate={progress.passRate}
        onPass={(at, rate) => {
          // 修了済みの受け直しでは、修了時の日時・正答率のまま
          if (!completedOnOpen) setScoreRate(rate);
          setCompletedAt(at);
          setPhase("done");
        }}
        onBack={() => setPhase("slides")}
        backLabel={progress.mode === "video" && video ? "動画に戻る" : undefined}
      />
    );
  }

  if (phase === "done") {
    return (
      <CompletionView
        course={course}
        learnerName={learnerName}
        issuerName={issuerName}
        homeHref={homeHref}
        completedAt={completedAt}
        certificateNo={progress.certificateNo}
        passRate={progress.passRate}
        scoreRate={scoreRate}
        onReview={() => {
          setCurrent(0);
          setPhase("slides");
        }}
        reviewLabel={progress.mode === "video" && video ? "動画をもう一度見る" : undefined}
      />
    );
  }

  // --- 動画で受講する配信（V07）---
  if (progress.mode === "video" && video) {
    return (
      <VideoLesson
        title={course.title}
        deliveryId={deliveryId}
        video={video}
        progress={progress}
        homeHref={homeHref}
        onProceed={() => setPhase("quiz")}
        sources={deckSourceList(course.slides)}
      />
    );
  }

  // --- slides phase ---
  const slide = course.slides[current];
  const isLast = current === n - 1;
  // 最後の1枚より前をすべて見ていればテストに進める（最後の1枚はテストに進むときに記録する）
  const reachedEnd = isLast && Array.from({ length: n - 1 }, (_, i) => i + 1).every((i) => viewed.has(i));

  function go(next: number) {
    void record(current); // 待たずに次へ（記録は裏で順番に送られる）
    setCurrent(Math.max(0, Math.min(n - 1, next)));
    window.scrollTo({ top: 0 });
  }

  async function proceedToQuiz() {
    setMovingToQuiz(true);
    const ok = await record(current);
    setMovingToQuiz(false);
    if (ok || !progress.open) setPhase("quiz");
  }

  return (
    <div className="relative flex min-h-screen flex-col bg-slate-950 text-slate-100">
      {saveError && (
        <div role="alert" className="border-b border-warning/40 bg-warning/10 px-4 py-2 text-center text-xs text-warning sm:text-sm">
          {saveError}
        </div>
      )}

      {/* progress bar */}
      <div className="h-1 w-full bg-slate-800">
        <div className="h-full bg-primary-bright transition-all" style={{ width: `${((current + 1) / n) * 100}%` }} />
      </div>

      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 pt-4 pb-24 sm:px-6 sm:py-8">
        <div className="mb-4 flex items-center justify-between gap-2 text-xs text-slate-400">
          <Link href={homeHref} className="hover:text-slate-200">
            ← 受講する教材の一覧
          </Link>
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1 tabular-nums text-slate-300" title="この画面を開いてからの学習時間">
              <Clock className="size-3 text-primary-bright" />
              {formatClock(sessionSec)}
            </span>
            <span className="tabular-nums">
              <span className="hidden sm:inline">{course.title} ・ </span>
              {current + 1} / {n}
            </span>
          </div>
        </div>

        {/* slide */}
        <div className="flex flex-1 flex-col rounded-md border border-slate-800 bg-slate-900 p-4 sm:p-8">
          <div className="mb-4 flex items-start gap-3 sm:mb-6">
            {/* 受講の開始（1枚目） */}
            {current === 0 && <Mascot pose="motivated" size="sm" onDark className="sm:size-16" />}
            <h2 className="font-heading text-2xl leading-tight font-bold sm:text-3xl">{slide.title}</h2>
          </div>
          <SlideBody slide={slide} />

          <div className="mt-auto pt-6 sm:pt-8">
            <div className="border-t border-slate-700 pt-4">
              <div className="mb-1 text-xs font-medium text-slate-400">講師ナレーション</div>
              <p className="text-sm leading-relaxed text-slate-300">{slide.narration}</p>
            </div>
          </div>
        </div>

        {/* controls */}
        <div className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-2 border-t border-slate-800 bg-slate-950 p-4 sm:static sm:mt-6 sm:border-0 sm:bg-transparent sm:p-0">
          <Button
            variant="outline"
            size="lg"
            disabled={current === 0}
            onClick={() => go(current - 1)}
            className="h-12 gap-1 border-slate-700 bg-transparent text-slate-200 hover:bg-slate-800 sm:h-9"
          >
            <ChevronLeft className="size-4" />
            前へ
          </Button>

          {!isLast ? (
            <Button size="lg" onClick={() => go(current + 1)} className="h-12 flex-1 gap-1 sm:h-9 sm:flex-none">
              次へ
              <ChevronRight className="size-4" />
            </Button>
          ) : reachedEnd ? (
            <Button size="lg" onClick={proceedToQuiz} disabled={movingToQuiz} className="h-12 flex-1 gap-2 sm:h-9 sm:flex-none">
              {movingToQuiz ? <Loader2 className="size-4 animate-spin" /> : <ListChecks className="size-4" />}
              確認テストに進む
            </Button>
          ) : (
            <span className="text-xs text-slate-500">まだ見ていないスライドがあります。すべて見てからテストに進めます</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 確認テスト：正答率が会社の合格基準以上で合格（T11）。採点はサーバー（DB の正解）で行う。
// 受けるたびに問題と選択肢の順番を入れ替え、回答は「元の選択肢の番号」で送る（選択肢そのもので採点される）。
// 不合格のときは正解を表示しない（○×と、選んだ選択肢の解説だけ）。合格すると正解と全体の解説を表示する
// ---------------------------------------------------------------------------
type QuizOrder = { q: number; opts: number[] }[];

function shuffled<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

function makeOrder(course: Course): QuizOrder {
  return shuffled(course.quiz.map((_, q) => q)).map((q) => ({
    q,
    opts: shuffled(course.quiz[q].options.map((_, o) => o)),
  }));
}

function QuizView({
  course,
  deliveryId,
  canSubmit,
  passRate,
  onPass,
  onBack,
  backLabel = "スライドに戻る",
}: {
  course: Course;
  deliveryId: string;
  canSubmit: boolean;
  passRate: number;
  onPass: (completedAt: string | null, scoreRate: number) => void;
  onBack: () => void;
  backLabel?: string;
}) {
  // 画面を開いた後（クリックで表示）にだけ作るので、サーバーの描画と食い違わない
  const [order, setOrder] = useState<QuizOrder>(() => makeOrder(course));
  // 元の問題の番号 → 選んだ元の選択肢の番号
  const [answers, setAnswers] = useState<(number | null)[]>(() => course.quiz.map(() => null));
  const [result, setResult] = useState<Extract<QuizResult, { ok: true }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, startSending] = useTransition();

  const submitted = result !== null;
  const allAnswered = answers.every((a) => a !== null);
  const passed = !!result?.passed;
  const failed = submitted && !passed;
  const rate = result && result.total ? Math.round((result.correct / result.total) * 100) : 0;

  function select(q: number, o: number) {
    if (submitted) return;
    setAnswers((prev) => prev.map((a, i) => (i === q ? o : a)));
  }

  function submit() {
    setError(null);
    startSending(async () => {
      const r = await submitQuizAction(deliveryId, answers.map((a) => a ?? -1));
      if (r.ok) setResult(r);
      else setError(r.error);
    });
  }

  function retry() {
    setOrder(makeOrder(course)); // 受け直すたびに並べ替える
    setAnswers(course.quiz.map(() => null));
    setResult(null);
    window.scrollTo({ top: 0 });
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <div className="mx-auto w-full max-w-2xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        <div className="mb-6 flex items-center gap-2">
          {submitted ? (
            <ListChecks className="size-5 text-primary-bright" />
          ) : (
            <Mascot pose="quiz-start" size="sm" onDark />
          )}
          <h1 className="font-heading text-xl font-bold">確認テスト</h1>
          <span className="ml-auto text-xs text-slate-400">{passRateText(passRate)}で合格</span>
        </div>

        <div className="flex flex-col gap-8">
          {order.map(({ q, opts }, di) => {
            const quiz = course.quiz[q];
            const fb = result?.feedback[q];
            const reveal = typeof fb?.answer_index === "number";
            return (
              <div key={q}>
                <p className="mb-4 text-base leading-relaxed font-medium sm:text-lg">
                  {submitted && (
                    <span className={`mr-2 font-bold ${fb?.correct ? "text-success-bright" : "text-destructive-bright"}`}>
                      {fb?.correct ? "○" : "×"}
                    </span>
                  )}
                  Q{di + 1}. {quiz.question}
                </p>
                <div className="flex flex-col gap-2">
                  {opts.map((o, dj) => {
                    const selected = answers[q] === o;
                    const isAnswer = reveal && fb?.answer_index === o;
                    let cls = "border-slate-700 bg-slate-900 hover:border-primary/60";
                    if (submitted && (isAnswer || (selected && fb?.correct))) cls = "border-success bg-success/10";
                    else if (submitted && selected) cls = "border-destructive bg-destructive/10";
                    else if (selected) cls = "border-primary bg-primary/10";
                    return (
                      <button
                        key={o}
                        type="button"
                        onClick={() => select(q, o)}
                        disabled={submitted || sending}
                        className={`flex min-h-12 items-center gap-2 rounded-md border px-4 py-2 text-left text-base transition-colors sm:text-sm ${cls}`}
                      >
                        <span
                          className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-xs ${
                            selected ? "border-primary/60 bg-primary-bright text-slate-900" : "border-slate-600 text-slate-400"
                          }`}
                        >
                          {String.fromCharCode(65 + dj)}
                        </span>
                        <span className="text-slate-200">{quiz.options[o]}</span>
                      </button>
                    );
                  })}
                </div>
                {submitted && fb && (
                  <div className="mt-2 flex items-start gap-3 text-sm text-slate-400">
                    {/* 1問ごとの答え合わせ（○×と同じ意味なので飾り） */}
                    <Mascot pose={fb.correct ? "correct" : "incorrect"} size="sm" onDark />
                    <div className="flex flex-col gap-1 pt-1">
                      {fb.chosen_explanation && <p>あなたの回答について：{fb.chosen_explanation}</p>}
                      {reveal && fb.explanation && <p>解説：{fb.explanation}</p>}
                      {!reveal && !fb.correct && !fb.chosen_explanation && <p>不正解です。スライドを見直してみましょう。</p>}
                      {fb.correct && !fb.chosen_explanation && !(reveal && fb.explanation) && <p>正解です。</p>}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {error && (
          <p role="alert" className="mt-8 border-y border-destructive/40 py-4 text-center text-sm text-destructive-bright">
            {error}
          </p>
        )}
        {!canSubmit && (
          <p className="mt-8 text-center text-sm text-slate-400">この配信は受付を終了しているため、回答を送信できません。</p>
        )}

        {failed && result && (
          <div className="mt-8 flex flex-col items-center border-y border-destructive/40 py-4 text-center">
            <Mascot pose="face-sad" size="md" onDark className="mb-2" />
            <p className="font-medium text-destructive-bright">
              不合格：正答率 {rate}%（合格は{passRateText(result.passRate)}）
            </p>
            <p className="mt-1 text-sm text-slate-400">
              解説を読んでから、もう一度挑戦してください。問題と選択肢の順番は受けるたびに変わります。
            </p>
          </div>
        )}
        {passed && result && (
          <div className="mt-8 flex flex-col items-center border-y border-success/40 py-4 text-center">
            <Mascot pose="face-joy" size="md" onDark className="mb-2" />
            <p className="font-medium text-success-bright">
              合格：正答率 {rate}%（{result.correct}/{result.total}問）
            </p>
          </div>
        )}

        {/* actions */}
        <div className="mt-8 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <Button
            variant="ghost"
            onClick={onBack}
            className="h-12 text-slate-400 hover:bg-slate-800 hover:text-slate-200 sm:h-8"
          >
            <ChevronLeft className="size-4" />
            {backLabel}
          </Button>

          {!submitted ? (
            <Button size="lg" onClick={submit} disabled={!allAnswered || sending || !canSubmit} className="h-12 gap-2 sm:h-9">
              {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              {sending ? "採点しています…" : "回答を送信"}
            </Button>
          ) : passed ? (
            <Button
              size="lg"
              onClick={() => onPass(result?.completedAt ?? null, rate)}
              className="h-12 gap-2 bg-success text-white hover:bg-success/90 sm:h-9"
            >
              受講完了へ
              <ChevronRight className="size-4" />
            </Button>
          ) : (
            <Button size="lg" onClick={retry} className="h-12 gap-2 sm:h-9">
              <RotateCcw className="size-4" />
              もう一度挑戦する
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Completion screen
// ---------------------------------------------------------------------------
function CompletionView({
  course,
  learnerName,
  issuerName,
  homeHref,
  completedAt,
  certificateNo,
  passRate,
  scoreRate,
  onReview,
  reviewLabel = "スライドをもう一度見る",
}: {
  course: Course;
  learnerName: string;
  issuerName: string;
  homeHref: string;
  completedAt: string | null;
  certificateNo: string;
  passRate: number;
  scoreRate: number | null;
  onReview: () => void;
  reviewLabel?: string;
}) {
  const [showCert, setShowCert] = useState(false);

  return (
    <>
      <div
        className={`flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4 text-center text-slate-100 sm:px-6 ${
          showCert ? "print:hidden" : ""
        }`}
      >
        <CheckCircle2 className="size-12 text-success-bright" />
        <h1 className="mt-6 font-heading text-3xl font-bold sm:text-4xl">受講完了</h1>
        <p className="mt-3 max-w-md text-base text-slate-300 sm:text-lg">
          「{course.title}」の教育コースを修了しました。お疲れさまでした。
        </p>
        <p className="mt-2 text-sm text-success-bright">
          {scoreRate !== null && `テスト正答率：${scoreRate}%`}
          {completedAt && <span suppressHydrationWarning>（修了日：{formatJpDate(new Date(completedAt))}）</span>}
        </p>

        <div className="mt-8 flex w-full max-w-sm flex-col gap-2 sm:w-auto sm:max-w-none sm:flex-row sm:items-center">
          <Button
            size="lg"
            onClick={() => setShowCert(true)}
            className="h-12 gap-2 sm:h-9"
          >
            <Award className="size-4" />
            受講修了証を表示
          </Button>
          <Link href={homeHref}>
            <Button
              variant="outline"
              size="lg"
              className="h-12 w-full border-slate-700 bg-transparent text-slate-200 hover:bg-slate-800 sm:h-9 sm:w-auto"
            >
              他の教材を受講する
            </Button>
          </Link>
          <Button
            variant="ghost"
            size="lg"
            onClick={onReview}
            className="h-12 text-slate-400 hover:bg-slate-800 hover:text-slate-200 sm:h-9"
          >
            {reviewLabel}
          </Button>
        </div>
      </div>

      {showCert && (
        <CertificateModal
          course={course}
          recipient={learnerName}
          issuer={issuerName}
          completedAt={completedAt}
          certificateNo={certificateNo}
          passRate={passRate}
          scoreRate={scoreRate}
          onClose={() => setShowCert(false)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Personal completion certificate (表彰状風). Rendered as a full-screen overlay
// so that, on print, the background completion view is hidden (print:hidden)
// and only this certificate sheet remains.
// ---------------------------------------------------------------------------
function CertificateModal({
  course,
  recipient,
  issuer,
  completedAt,
  certificateNo,
  passRate,
  scoreRate,
  onClose,
}: {
  course: Course;
  recipient: string;
  issuer: string;
  completedAt: string | null;
  certificateNo: string;
  passRate: number;
  scoreRate: number | null;
  onClose: () => void;
}) {
  const mark = shortName(issuer).slice(0, 1);

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/60 print:static print:overflow-visible print:bg-white">
      {/* Toolbar — never printed */}
      <div className="flex items-center justify-end gap-2 p-4 print:hidden">
        <Button onClick={() => window.print()} className="gap-2">
          <Printer className="size-4" />
          PDF保存 / 印刷
        </Button>
        <Button
          variant="ghost"
          onClick={onClose}
          className="gap-2 text-slate-200 hover:bg-white/10 hover:text-white"
        >
          <X className="size-4" />
          閉じる
        </Button>
      </div>

      {/* Certificate sheet */}
      <div className="flex justify-center px-4 pb-12 print:p-0">
        <div className="relative w-full max-w-2xl bg-white p-2 print:max-w-none sm:p-4">
          <div className="border-[3px] border-double border-primary/60 px-4 py-8 text-center text-slate-800 sm:px-12 sm:py-12">
            {/* 発行元（テナント）のロゴ。未登録なら頭文字のマークで代替 */}
            <div className="flex items-center justify-center gap-2">
              <span
                aria-hidden
                className="flex size-8 items-center justify-center rounded-md bg-primary font-heading text-sm font-bold text-primary-foreground"
              >
                {mark}
              </span>
              <span className="text-sm font-medium text-slate-700">{issuer}</span>
            </div>

            <h1 className="mt-6 font-heading text-3xl font-bold tracking-[0.15em] text-slate-900 sm:text-4xl">
              受講修了証
            </h1>
            <p className="mt-1 text-xs tracking-[0.2em] text-slate-400 uppercase">
              Certificate of Completion
            </p>

            {/* Recipient */}
            <p className="mt-8 font-heading text-2xl font-bold text-slate-900">
              {recipient}　殿
            </p>

            {/* Statement */}
            <p className="mx-auto mt-6 max-w-md text-sm leading-loose text-slate-700">
              あなたは、当社の情報セキュリティ教育
              「<span className="font-medium text-slate-900">{course.title}</span>」
              を受講し、確認テストで合格基準（{passRateText(passRate)}）を満たして修了されたことを証します。
            </p>
            {scoreRate !== null && <p className="mt-4 text-sm text-slate-600">確認テスト正答率：{scoreRate}%</p>}

            {/* Footer */}
            <div className="mt-10 flex flex-col items-center gap-6 sm:flex-row sm:items-end sm:justify-between">
              <div className="text-center text-xs text-slate-500 sm:text-left">
                <p suppressHydrationWarning>修了日：{completedAt ? formatJpDate(new Date(completedAt)) : "—"}</p>
                <p className="mt-1">証明番号：{certificateNo}</p>
              </div>
              <div className="flex flex-col items-center">
                <div className="flex size-16 items-center justify-center rounded-full border-2 border-primary/70 font-heading text-xl font-bold text-primary">
                  {mark}
                </div>
                <p className="mt-2 text-xs font-medium text-slate-700">
                  {issuer}
                  <br />
                  情報セキュリティ教育事務局
                </p>
                {/* 監修の表記はデモの見本だけ（本番の標準教材は監修前のため出さない） */}
                {DEMO_MODE && (
                  <p className="mt-1 text-xs text-slate-400">
                    監修：E&Nコンサルティング
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
