"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  ListChecks,
  RotateCcw,
  Send,
  AlertTriangle,
  Award,
  Printer,
  X,
  Clock,
  Lock,
  CheckCircle2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { SlideBody } from "@/components/slide-body";
import { getCourse } from "@/constants/courses";
import { getTenant } from "@/constants/distribution";
import type { Course, Tenant } from "@/lib/types";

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

export default function CoursePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const course = getCourse(id);

  const [phase, setPhase] = useState<Phase>("slides");
  const [current, setCurrent] = useState(0);
  const [maxReached, setMaxReached] = useState(0); // furthest slide viewed

  // --- 詳細学習ログ（擬似計測）---
  const [sessionSec, setSessionSec] = useState(0); // 累計学習秒数（ライブ表示）
  const [logSaved, setLogSaved] = useState(false); // 保存インジケーター表示
  const [savingLog, setSavingLog] = useState(false);
  const [savedSummary, setSavedSummary] = useState("");
  const dwellRef = useRef<number[]>([]); // 各スライドの滞在秒数（擬似）
  const slideEnterRef = useRef<number | null>(null);

  // スライド受講中は裏でタイマーが回り、累計学習秒数を計測する。
  useEffect(() => {
    if (phase !== "slides") return;
    slideEnterRef.current = Date.now();
    const t = setInterval(() => setSessionSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // --- not found ---
  if (!course) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-950 px-6 text-center text-slate-200">
        <AlertTriangle className="size-8 text-warning-bright" />
        <h1 className="font-heading text-2xl font-bold">教材が見つかりません</h1>
        <p className="max-w-md text-slate-400">
          指定された教材ID「{id}」は存在しないか、公開が終了しています。
          教材一覧から選び直してください。
        </p>
        <Link href="/pages/course">
          <Button className="mt-2 gap-2">
            <ChevronLeft className="size-4" />
            教材一覧へ戻る
          </Button>
        </Link>
      </div>
    );
  }

  if (phase === "quiz") {
    return (
      <QuizView
        course={course}
        onPass={() => setPhase("done")}
        onBack={() => setPhase("slides")}
      />
    );
  }

  if (phase === "done") {
    return <CompletionView course={course} />;
  }

  // --- slides phase ---
  const slide = course.slides[current];
  const isLast = current === course.slides.length - 1;
  const reachedEnd = maxReached >= course.slides.length - 1;

  // 現在スライドの滞在秒数を擬似的に積算し、タイマーをリセットする。
  function recordDwell() {
    if (slideEnterRef.current != null) {
      const sec = (Date.now() - slideEnterRef.current) / 1000;
      dwellRef.current[current] = (dwellRef.current[current] ?? 0) + sec;
    }
    slideEnterRef.current = Date.now();
  }

  function go(next: number) {
    recordDwell();
    const clamped = Math.max(0, Math.min(course!.slides.length - 1, next));
    setCurrent(clamped);
    setMaxReached((m) => Math.max(m, clamped));
    window.scrollTo({ top: 0 });
  }

  // テストに進む直前に学習ログを「暗号化保存」する演出を挟む。
  function proceedToQuiz() {
    recordDwell();
    const total = Math.max(sessionSec, 1);
    const mm = Math.floor(total / 60);
    const ss = total % 60;
    setSavedSummary(`総学習時間 ${mm}分${String(ss).padStart(2, "0")}秒`);
    setSavingLog(true);
    setLogSaved(true);
    setTimeout(() => setPhase("quiz"), 1400);
  }

  return (
    <div className="relative flex min-h-screen flex-col bg-slate-950 text-slate-100">
      {/* 学習ログ保存インジケーター（テスト遷移直前に一瞬表示） */}
      {logSaved && (
        <div className="fixed inset-x-0 top-4 z-50 flex justify-center px-4 duration-300 animate-in fade-in slide-in-from-top-2">
          <div className="flex max-w-xl items-center gap-2 rounded-md border border-success/40 bg-slate-900 px-4 py-2 text-xs text-success-bright sm:text-sm">
            <Lock className="size-4 shrink-0" />
            <span>
              学習ログ（スライドごとの滞在時間・総学習時間）を保存しました
              {savedSummary && (
                <span className="ml-1 text-success-bright/80">
                  （{savedSummary}）
                </span>
              )}
            </span>
            <CheckCircle2 className="size-4 shrink-0 text-success-bright" />
          </div>
        </div>
      )}

      {/* progress bar */}
      <div className="h-1 w-full bg-slate-800">
        <div
          className="h-full bg-primary-bright transition-all"
          style={{
            width: `${((current + 1) / course.slides.length) * 100}%`,
          }}
        />
      </div>

      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 pt-4 pb-24 sm:px-6 sm:py-8">
        <div className="mb-4 flex items-center justify-between gap-2 text-xs text-slate-400">
          <Link href="/pages/course" className="hover:text-slate-200">
            ← 教材一覧
          </Link>
          <div className="flex items-center gap-3">
            {/* 裏で回っている学習タイマー */}
            <span className="flex items-center gap-1 tabular-nums text-slate-300">
              <Clock className="size-3 text-primary-bright" />
              {formatClock(sessionSec)}
            </span>
            <span className="tabular-nums">
              <span className="hidden sm:inline">{course.title} ・ </span>
              {current + 1} / {course.slides.length}
            </span>
          </div>
        </div>

        {/* slide */}
        <div className="flex flex-1 flex-col rounded-md border border-slate-800 bg-slate-900 p-4 sm:p-8">
          <h2 className="mb-4 font-heading text-2xl leading-tight font-bold sm:mb-6 sm:text-3xl">
            {slide.title}
          </h2>
          <SlideBody slide={slide} />

          <div className="mt-auto pt-6 sm:pt-8">
            <div className="border-t border-slate-700 pt-4">
              <div className="mb-1 text-xs font-medium text-slate-400">
                講師ナレーション
              </div>
              <p className="text-sm leading-relaxed text-slate-300">
                {slide.narration}
              </p>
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
            <Button
              size="lg"
              onClick={() => go(current + 1)}
              className="h-12 flex-1 gap-1 sm:h-9 sm:flex-none"
            >
              次へ
              <ChevronRight className="size-4" />
            </Button>
          ) : reachedEnd ? (
            <Button
              size="lg"
              onClick={proceedToQuiz}
              disabled={savingLog}
              className="h-12 flex-1 gap-2 sm:h-9 sm:flex-none"
            >
              {savingLog ? (
                <>
                  <Lock className="size-4" />
                  学習ログを保存中...
                </>
              ) : (
                <>
                  <ListChecks className="size-4" />
                  確認テストに進む
                </>
              )}
            </Button>
          ) : (
            <span className="text-xs text-slate-500">
              最後まで読み進めてください
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Quiz view: every question must be answered correctly (100%) to pass.
// ---------------------------------------------------------------------------
function QuizView({
  course,
  onPass,
  onBack,
}: {
  course: Course;
  onPass: () => void;
  onBack: () => void;
}) {
  const [answers, setAnswers] = useState<(number | null)[]>(
    () => course.quiz.map(() => null)
  );
  const [submitted, setSubmitted] = useState(false);

  const allAnswered = answers.every((a) => a !== null);
  const correctCount = useMemo(
    () =>
      course.quiz.reduce(
        (acc, q, i) => acc + (answers[i] === q.answer_index ? 1 : 0),
        0
      ),
    [answers, course.quiz]
  );
  const passed = submitted && correctCount === course.quiz.length;
  const failed = submitted && correctCount < course.quiz.length;

  function select(qIndex: number, oIndex: number) {
    if (submitted) return;
    setAnswers((prev) => prev.map((a, i) => (i === qIndex ? oIndex : a)));
  }

  function retry() {
    setAnswers(course.quiz.map(() => null));
    setSubmitted(false);
  }

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <div className="mx-auto w-full max-w-2xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
        <div className="mb-6 flex items-center gap-2">
          <ListChecks className="size-5 text-primary-bright" />
          <h1 className="font-heading text-xl font-bold">確認テスト</h1>
          <span className="ml-auto text-xs text-slate-400">全問正解で合格</span>
        </div>

        <div className="flex flex-col gap-8">
          {course.quiz.map((q, qi) => (
            <div key={qi}>
              <p className="mb-4 text-base leading-relaxed font-medium sm:text-lg">
                Q{qi + 1}. {q.question}
              </p>
              <div className="flex flex-col gap-2">
                {q.options.map((o, oi) => {
                  const selected = answers[qi] === oi;
                  const isAnswer = q.answer_index === oi;
                  let cls =
                    "border-slate-700 bg-slate-900 hover:border-primary/60";
                  if (submitted && isAnswer)
                    cls = "border-success bg-success/10";
                  else if (submitted && selected && !isAnswer)
                    cls = "border-destructive bg-destructive/10";
                  else if (selected) cls = "border-primary bg-primary/10";

                  return (
                    <button
                      key={oi}
                      type="button"
                      onClick={() => select(qi, oi)}
                      disabled={submitted}
                      className={`flex min-h-12 items-center gap-2 rounded-md border px-4 py-2 text-left text-base transition-colors sm:text-sm ${cls}`}
                    >
                      <span
                        className={`flex size-6 shrink-0 items-center justify-center rounded-full border text-xs ${
                          selected
                            ? "border-primary/60 bg-primary-bright text-slate-900"
                            : "border-slate-600 text-slate-400"
                        }`}
                      >
                        {String.fromCharCode(65 + oi)}
                      </span>
                      <span className="text-slate-200">{o}</span>
                    </button>
                  );
                })}
              </div>
              {submitted && q.explanation && (
                <p className="mt-2 text-sm text-slate-400">解説：{q.explanation}</p>
              )}
            </div>
          ))}
        </div>

        {/* result banner */}
        {failed && (
          <div className="mt-8 border-y border-destructive/40 py-4 text-center">
            <p className="font-medium text-destructive-bright">
              不合格：正答率{" "}
              {Math.round((correctCount / course.quiz.length) * 100)}%
            </p>
            <p className="mt-1 text-sm text-slate-400">
              全問正解が必要です。もう一度挑戦してください。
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
            スライドに戻る
          </Button>

          {!submitted ? (
            <Button
              size="lg"
              onClick={() => setSubmitted(true)}
              disabled={!allAnswered}
              className="h-12 gap-2 sm:h-9"
            >
              <Send className="size-4" />
              回答を送信
            </Button>
          ) : passed ? (
            <Button
              size="lg"
              onClick={onPass}
              className="h-12 gap-2 bg-success text-white hover:bg-success/90 sm:h-9"
            >
              受講完了へ
              <ChevronRight className="size-4" />
            </Button>
          ) : (
            <Button
              size="lg"
              onClick={retry}
              className="h-12 gap-2 sm:h-9"
            >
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
function CompletionView({ course }: { course: Course }) {
  const params = useSearchParams();
  const tenant = getTenant(params.get("corp"));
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
          「{course.title}」の教育コースを全問正解で修了しました。
          お疲れさまでした。
        </p>
        <p className="mt-2 text-sm text-success-bright">テスト正解率：100%</p>

        <div className="mt-8 flex w-full max-w-sm flex-col gap-2 sm:w-auto sm:max-w-none sm:flex-row sm:items-center">
          <Button
            size="lg"
            onClick={() => setShowCert(true)}
            className="h-12 gap-2 sm:h-9"
          >
            <Award className="size-4" />
            受講修了証を表示
          </Button>
          <Link href="/pages/course">
            <Button
              variant="outline"
              size="lg"
              className="h-12 w-full border-slate-700 bg-transparent text-slate-200 hover:bg-slate-800 sm:h-9 sm:w-auto"
            >
              他の教材を受講する
            </Button>
          </Link>
          <Link href="/">
            <Button
              variant="ghost"
              className="h-12 w-full text-slate-300 hover:bg-slate-800 hover:text-slate-100 sm:h-8 sm:w-auto"
            >
              ホームへ戻る
            </Button>
          </Link>
        </div>
      </div>

      {showCert && (
        <CertificateModal
          course={course}
          tenant={tenant}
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
  tenant,
  onClose,
}: {
  course: Course;
  tenant?: Tenant;
  onClose: () => void;
}) {
  // Sample recipient — in production this is the authenticated learner.
  const recipient = "山田 太郎";
  const issuer = tenant?.name ?? "ISMS教育事務局";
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
              {tenant?.logo_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={tenant.logo_url} alt={issuer} className="h-8 w-auto" />
              ) : (
                <span
                  aria-hidden
                  className="flex size-8 items-center justify-center rounded-md bg-primary font-heading text-sm font-bold text-primary-foreground"
                >
                  {mark}
                </span>
              )}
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
              あなたは、{tenant ? "当社の" : ""}情報セキュリティ教育
              「<span className="font-medium text-slate-900">{course.title}</span>」
              を受講し、確認テストに全問正解して修了されたことを証します。
            </p>
            <p className="mt-4 text-sm text-slate-600">確認テスト正解率：100%</p>

            {/* Footer */}
            <div className="mt-10 flex flex-col items-center gap-6 sm:flex-row sm:items-end sm:justify-between">
              <div className="text-center text-xs text-slate-500 sm:text-left">
                <p suppressHydrationWarning>発行日：{formatJpDate(new Date())}</p>
                <p className="mt-1">証明番号：CERT-{course.id}-0001</p>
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
                <p className="mt-1 text-xs text-slate-400">
                  監修：E&Nコンサルティング
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
