"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import {
  Sparkles,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Pencil,
  ListChecks,
  CheckCircle2,
  Presentation,
  FolderOpen,
  Send,
  ScrollText,
  Wand2,
  History,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { DistributionModal } from "@/components/distribution-modal";
import { PUBLIC_SOURCES, publicSource, sourceName } from "@/lib/sources";
import { SlideBody } from "@/components/slide-body";
import { LessonVideoPreview } from "@/components/admin/lesson-video-preview";
import { getActivePolicyRulesAction, getEstimateBasisAction } from "@/app/admin/generate/actions";
import { GenerateSettings, type OutputKind } from "@/components/admin/generate-settings";
import { DEFAULT_GENERATE_OPTIONS, type EstimateBasis, type GenerateOptions } from "@/lib/generate-options";
import { approveVersionAction, getVersionAction, saveDraftAction } from "@/app/admin/courses/actions";
import { charCount, QUIZ_CATEGORIES, SECTION_LABEL, slideTextProblems, TEXT_LIMITS } from "@/lib/deck-rules";
import type { SlideDeck } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { Mascot } from "@/components/mascot";

// Hybrid input: a curated set of common information-security topics + a free-text option.
// `keyword` is the concise term fed to the generation pipeline.
const TOPIC_OPTIONS = [
  {
    value: "personal-info",
    label: "個人情報の適切な取り扱い（Pマーク/ISMS準拠）",
    keyword: "個人情報",
  },
  {
    value: "password-mfa",
    label: "パスワード管理と多要素認証",
    keyword: "パスワード管理",
  },
  {
    value: "phishing",
    label: "標的型メール攻撃への対策",
    keyword: "標的型メール攻撃",
  },
  { value: "other", label: "その他（自由入力）", keyword: "" },
] as const;

/** 生成 API（/api/generate）から届く進み具合 */
type Progress =
  | { type: "started"; used: number; limit: number | null }
  | { type: "attempt"; attempt: number; maxAttempts: number }
  | { type: "writing"; slides: number; questions: number }
  | { type: "checking" }
  | { type: "retry"; reason: string }
  | { type: "fallback"; model: string };

/** 進み具合を画面の1行にする */
function progressText(p: Progress | null): string {
  if (!p || p.type === "started") return "AI に依頼しています…";
  if (p.type === "attempt") return p.attempt === 1 ? "AI が構成を考えています…" : `作り直しています（${p.attempt}回目）…`;
  if (p.type === "writing") {
    return p.questions > 0 ? `確認テストを作成中（${p.questions}問目）…` : p.slides > 0 ? `スライドを作成中（${p.slides}枚目）…` : "AI が構成を考えています…";
  }
  if (p.type === "checking") return "形式と分量を確認しています…";
  if (p.type === "fallback") return "別の AI モデルが引き継いで作成しました。形式を確認しています…";
  return `形式が合わなかったため作り直します（${p.reason}）`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 教材をつくる（生成 → 編集 → 下書きとして保存 → 承認 → 配信）。T14
 * - ?version=<版> ：その版を開いて編集する（下書きなら上書き、承認済みなら次の版の下書きを作る＝改訂）
 * - ?base=<版>    ：標準教材に自社規定を差し込む（自社のルールのスライドと問題だけを AI が作り、自社版の下書きにする）
 */
export default function GeneratePage({ searchParams }: { searchParams: Promise<{ version?: string; base?: string }> }) {
  const sp = use(searchParams);
  const openVersionId = sp.version && UUID.test(sp.version) ? sp.version : null;
  const baseVersionId = !openVersionId && sp.base && UUID.test(sp.base) ? sp.base : null;
  const { isOem } = useWorkspace();
  const [topic, setTopic] = useState<string>("personal-info");
  const [customKeyword, setCustomKeyword] = useState("");
  const [instruction, setInstruction] = useState("");
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [usage, setUsage] = useState<{ used: number; limit: number | null } | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [deck, setDeck] = useState<SlideDeck | null>(null);
  const [current, setCurrent] = useState(0);
  const [quizIndex, setQuizIndex] = useState(0);
  const [publishing, setPublishing] = useState(false);
  const [distOpen, setDistOpen] = useState(false);
  // 動画でのプレビュー（V06。開いたときだけ Remotion を読み込む）
  const [showVideo, setShowVideo] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // 生成履歴の ID（保存した版に書き込む）と、差し込みの元にした版
  const [generation, setGeneration] = useState<{ id: string; sourceVersionId: string | null } | null>(null);
  // 開いている版（改訂・下書きの編集）と、差し込みの元の教材
  const [opened, setOpened] = useState<{ courseId: string; versionNo: number; status: string; title: string } | null>(null);
  const [baseTitle, setBaseTitle] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  // 保存した下書き（deck が保存時と同じなら「保存済み」）と、承認の結果
  const [saved, setSaved] = useState<{ courseId: string; versionId: string; versionNo: number; deck: SlideDeck } | null>(null);
  const [approved, setApproved] = useState<{ slug: string; versionNo: number } | null>(null);
  // 作るもの：スライド／動画／スライドと動画。どれでも AI の生成は1回で、動画は承認した同じ版から書き出す
  const [output, setOutput] = useState<OutputKind>("slides");
  const [renderNote, setRenderNote] = useState<{ ok: boolean; text: string } | null>(null);
  // 教材の長さ・確認テストの問題数・対象と、生成前に出す見込みの元（単価・為替）
  const [genOptions, setGenOptions] = useState<GenerateOptions>(DEFAULT_GENERATE_OPTIONS);
  const [basis, setBasis] = useState<EstimateBasis | null>(null);
  useEffect(() => {
    let alive = true;
    void getEstimateBasisAction()
      .then((b) => alive && setBasis(b))
      .catch(() => {
        // 見込みが出せなくても生成はできる
      });
    return () => {
      alive = false;
    };
  }, []);

  // ?version= / ?base= の版を読み込む
  useEffect(() => {
    // 教材スタジオ（OEM）は標準教材の下書き・改訂だけ開ける（自社規定の差し込みは各社の管理者）
    const id = openVersionId ?? (isOem ? null : baseVersionId);
    if (!id) return;
    let alive = true;
    void getVersionAction(id).then((v) => {
      if (!alive) return;
      if (!v) {
        setOpenError("教材が見つかりませんでした（削除されたか、開く権限がありません）");
        return;
      }
      if (openVersionId) {
        if (v.scope !== (isOem ? "standard" : "tenant")) {
          setOpenError(
            isOem
              ? "教材スタジオで開けるのは標準教材だけです"
              : "この教材は改訂できません。標準教材は「自社規定を差し込む」で自社版を作ってください",
          );
          return;
        }
        // 作るときに選んだもの（承認したときに動画を書き出すか）を引き継ぐ
        if (v.status === "draft") setOutput(v.outputKind);
        setOpened({ courseId: v.courseId, versionNo: v.versionNo, status: v.status, title: v.deck.title ?? v.deck.keyword });
        setDeck(v.deck);
        // 下書きを開いたときは、その下書きに上書き保存する
        if (v.status === "draft") setSaved({ courseId: v.courseId, versionId: v.versionId, versionNo: v.versionNo, deck: v.deck });
      } else if (v.status === "approved") {
        setBaseTitle(v.deck.title ?? v.deck.keyword);
      } else {
        setOpenError("差し込みの元にできるのは、確認済みの教材だけです");
      }
    });
    return () => {
      alive = false;
    };
  }, [openVersionId, baseVersionId, isOem]);

  // --- 社内規定：会社の管理者の生成では、確認・有効化したルールが自動で反映される（T13） ---
  const [activeRules, setActiveRules] = useState<Awaited<ReturnType<typeof getActivePolicyRulesAction>> | null>(null);
  useEffect(() => {
    if (isOem) return;
    let alive = true;
    void getActivePolicyRulesAction().then((r) => alive && setActiveRules(r));
    return () => {
      alive = false;
    };
  }, [isOem]);
  const policyTitles = [...new Set((activeRules ?? []).map((r) => r.policyTitle))];

  const selectedTopic =
    TOPIC_OPTIONS.find((t) => t.value === topic) ?? TOPIC_OPTIONS[0];
  const isOther = topic === "other";
  // The keyword sent to the pipeline: preset term, or the free-text entry.
  const resolvedKeyword = baseVersionId ? (baseTitle ?? "") : isOther ? customKeyword.trim() : selectedTopic.keyword;
  const isSaved = saved !== null && deck !== null && saved.deck === deck;

  async function handleGenerate() {
    if (!resolvedKeyword || loading) return;
    if (opened && !confirm("今開いている教材の内容を、新しく生成した内容で置き換えますか？（保存するまで元の版は変わりません）")) return;
    setLoading(true);
    setProgress(null);
    setGenError(null);
    setDeck(null);
    setGeneration(null);
    setApproved(null);
    setSaveError(null);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          keyword: resolvedKeyword,
          instruction: instruction.trim() || undefined,
          ...(baseVersionId ? { baseVersionId } : { options: genOptions }),
        }),
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setGenError(body.error ?? `生成を始められませんでした（${res.status}）`);
        return;
      }
      // 1行に1つの JSON が順に届く（進み具合 → 結果）
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      let finished = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let nl: number;
        while ((nl = buf.indexOf(String.fromCharCode(10))) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line) as
            | Progress
            | { type: "done"; deck: SlideDeck; generationId: string; sourceVersionId: string | null }
            | { type: "error"; error: string };
          if (ev.type === "done") {
            setDeck(ev.deck);
            setGeneration({ id: ev.generationId, sourceVersionId: ev.sourceVersionId });
            setCurrent(0);
            setQuizIndex(0);
            // 教材スタジオ（保存しない）で動画を選んだときは、動画のプレビューを開く
            if (isOem && output !== "slides") setShowVideo(true);
            finished = true;
          } else if (ev.type === "error") {
            setGenError(ev.error);
            finished = true;
          } else {
            if (ev.type === "started") setUsage({ used: ev.used, limit: ev.limit });
            setProgress(ev);
          }
        }
      }
      if (!finished) setGenError("通信が途中で切れました。もう一度お試しください（今回の生成は回数に数えられている場合があります）");
    } catch {
      setGenError("生成に失敗しました。通信状況を確認して、もう一度お試しください");
    } finally {
      setLoading(false);
    }
  }

  // --- live editing helpers (mutate deck immutably so preview re-renders) ---
  function updateSlide(
    field: "title" | "narration",
    value: string
  ) {
    if (!deck) return;
    setDeck({
      ...deck,
      slides: deck.slides.map((s, i) =>
        i === current ? { ...s, [field]: value } : s
      ),
    });
  }

  function setSources(next: NonNullable<SlideDeck["slides"][number]["sources"]>) {
    if (!deck) return;
    setDeck({ ...deck, slides: deck.slides.map((s, i) => (i === current ? { ...s, sources: next } : s)) });
  }

  function removeSource(index: number) {
    if (!deck) return;
    setSources((deck.slides[current].sources ?? []).filter((_, i) => i !== index));
  }

  function addPublicSource(key: string) {
    const src = publicSource(key);
    if (!deck || !src) return;
    setSources([...(deck.slides[current].sources ?? []), src]);
  }

  function updateBullet(index: number, value: string) {
    if (!deck) return;
    setDeck({
      ...deck,
      slides: deck.slides.map((s, i) =>
        i === current
          ? { ...s, bullets: s.bullets.map((b, bi) => (bi === index ? value : b)) }
          : s
      ),
    });
  }

  function updateQuiz(field: "question" | "explanation" | "category", value: string) {
    if (!deck) return;
    setDeck({
      ...deck,
      quiz: deck.quiz.map((q, i) => (i === quizIndex ? { ...q, [field]: value } : q)),
    });
  }

  function updateQuizOption(index: number, value: string) {
    if (!deck) return;
    setDeck({
      ...deck,
      quiz: deck.quiz.map((q, i) =>
        i === quizIndex ? { ...q, options: q.options.map((o, oi) => (oi === index ? value : o)) } : q,
      ),
    });
  }

  function updateOptionExplanation(index: number, value: string) {
    if (!deck) return;
    setDeck({
      ...deck,
      quiz: deck.quiz.map((q, i) =>
        i === quizIndex
          ? { ...q, option_explanations: q.options.map((_, oi) => (oi === index ? value : (q.option_explanations?.[oi] ?? ""))) }
          : q,
      ),
    });
  }

  function setCorrectAnswer(index: number) {
    if (!deck) return;
    setDeck({
      ...deck,
      quiz: deck.quiz.map((q, i) => (i === quizIndex ? { ...q, answer_index: index } : q)),
    });
  }

  /** 下書きとして保存する（改訂中なら次の版、保存済みの下書きなら上書き） */
  async function handleSave() {
    if (!deck || publishing) return;
    setPublishing(true);
    setSaveError(null);
    try {
      const courseId = saved?.courseId ?? opened?.courseId ?? null;
      const res = await saveDraftAction({
        courseId,
        deck,
        generationId: generation?.id ?? null,
        sourceVersionId: courseId ? null : (generation?.sourceVersionId ?? null),
        outputKind: output,
      });
      if (!res.ok) {
        setSaveError(res.error);
        return;
      }
      setSaved({ courseId: res.courseId, versionId: res.versionId, versionNo: res.versionNo, deck });
      setApproved(null);
    } catch {
      setSaveError("保存できませんでした。通信状況を確認して、もう一度お試しください");
    } finally {
      setPublishing(false);
    }
  }

  /** 保存した下書きを承認する（配信できるようになる） */
  async function handleApprove() {
    if (!saved || !isSaved || publishing) return;
    if (
      !confirm(
        isOem
          ? `第${saved.versionNo}版を各社に提供しますか？提供すると、すべての契約企業の教材ライブラリに「未承認（運営提供）」として並び、各社の管理者が承認すると配信できるようになります。この版の内容は変更できなくなります。`
          : `第${saved.versionNo}版を承認しますか？承認すると配信できるようになり、この版の内容は変更できなくなります。`,
      )
    )
      return;
    setPublishing(true);
    setSaveError(null);
    try {
      const res = await approveVersionAction(saved.versionId);
      if (!res.ok || !res.slug) {
        setSaveError(res.error ?? (isOem ? "提供できませんでした" : "承認できませんでした"));
        return;
      }
      setApproved({ slug: res.slug, versionNo: saved.versionNo });
      // 「動画」「スライドと動画」で作った版は、承認と同時に書き出しを依頼している（運営が承認したときは全社共通の動画）
      if (res.render) {
        setRenderNote(
          res.render.ok
            ? { ok: true, text: `動画の書き出しを依頼しました${isOem ? "（全社共通の動画）" : ""}。終わるとメールでお知らせします（教材ライブラリの「動画」で状態を確認できます）。` }
            : { ok: false, text: `動画の書き出しを依頼できませんでした：${res.render.error ?? "不明なエラー"}（教材ライブラリの「動画」からもう一度依頼できます）` },
        );
      }
      if (output !== "video" && !isOem) setDistOpen(true);
    } finally {
      setPublishing(false);
    }
  }

  const slide = deck?.slides[current];
  const quiz = deck?.quiz[Math.min(quizIndex, (deck?.quiz.length ?? 1) - 1)];

  return (
    <div className="min-h-screen bg-background">
      {/* Top bar */}
      <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-6">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="font-heading text-base font-semibold">
              {isOem ? "教材スタジオ" : "教材をつくる"}
            </h1>
            <p className="text-xs text-muted-foreground">
              {isOem
                ? "監修教材の生成・直感編集（全契約企業向け）"
                : "自社規定を反映した情報セキュリティ教育コンテンツ作成"}
            </p>
          </div>
        </div>
        <Link href="/admin/materials" className="hidden sm:block">
          <Button variant="outline" size="sm" className="gap-2">
            {isOem ? (
              <FolderOpen className="size-3.5" />
            ) : (
              <ScrollText className="size-3.5" />
            )}
            {isOem ? "参考資料を確認" : "社内規定を確認"}
          </Button>
        </Link>
      </header>

      {/* 開いている版（改訂・下書きの編集）／差し込みの元の教材 */}
      {(opened || baseVersionId || openError) && (
        <div className="border-b bg-card px-6 py-3 text-sm">
          {openError ? (
            <p role="alert" className="text-destructive">
              {openError}
            </p>
          ) : opened ? (
            <p className="flex items-center gap-2">
              <History className="size-4 shrink-0 text-muted-foreground" />
              <span>
                「{opened.title}」第{opened.versionNo}版を{opened.status === "draft" ? "編集しています（下書き）" : "改訂しています。保存すると新しい版の下書きになります"}。
                <span className="text-muted-foreground">下の「スライド生成」で作り直すこともできます。</span>
              </span>
            </p>
          ) : (
            <p className="flex items-center gap-2">
              <Wand2 className="size-4 shrink-0 text-muted-foreground" />
              <span>
                {baseTitle ? `標準教材「${baseTitle}」に自社規定を差し込みます。` : "標準教材を読み込んでいます…"}
                <span className="text-muted-foreground">
                  標準教材の内容はそのまま使い、AI は自社のルールのスライド（1〜2枚）と確認問題（1〜2問）だけを作ります。
                </span>
              </span>
            </p>
          )}
        </div>
      )}

      {/* Hybrid input: topic selection + free-text supplement */}
      <div className="border-b bg-muted/30 px-6 py-4">
        <div className="flex flex-col gap-4">
          {/* Topic selection (radio-style choices) */}
          <div className={baseVersionId ? "hidden" : undefined}>
            <label className="mb-2 block text-xs font-medium text-muted-foreground">
              教育テーマを選択
            </label>
            <div className="flex flex-wrap gap-2">
              {TOPIC_OPTIONS.map((t) => {
                const active = topic === t.value;
                return (
                  <button
                    key={t.value}
                    type="button"
                    onClick={() => setTopic(t.value)}
                    aria-pressed={active}
                    className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm transition-colors ${
                      active
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-input text-muted-foreground hover:border-primary/40 hover:text-foreground"
                    }`}
                  >
                    <span
                      className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${
                        active ? "border-primary" : "border-muted-foreground/40"
                      }`}
                    >
                      {active && (
                        <span className="size-2 rounded-full bg-primary" />
                      )}
                    </span>
                    {t.label}
                  </button>
                );
              })}
            </div>
            {isOther && (
              <Input
                value={customKeyword}
                onChange={(e) => setCustomKeyword(e.target.value)}
                data-testid="theme-keyword"
                placeholder="例：クリアデスク・クリアスクリーン、情報資産の分類 など"
                onKeyDown={(e) => e.key === "Enter" && handleGenerate()}
                className="mt-2"
              />
            )}
          </div>

          {/* 作るもの・教材の長さ・問題数・対象と見込み（会社の管理者・OEM で共通）。AI の生成は1回で、動画は同じ版から作る */}
          <GenerateSettings
            isOem={isOem}
            output={output}
            onOutputChange={setOutput}
            outputLocked={!!approved}
            options={genOptions}
            onOptionsChange={setGenOptions}
            showDeckSettings={!baseVersionId}
            basis={basis}
            disabled={loading}
          />

          {/* 社内規定：会社の管理者は、確認・有効化したルールを自動で反映。OEM の生成では使わない */}
          {!isOem ? (
            <div className="flex items-center gap-4 rounded-md border border-l-2 border-l-primary p-4">
              <ScrollText className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {activeRules === null
                    ? "社内規定を確認しています…"
                    : activeRules.length > 0
                      ? `自社の社内規定のルール（${activeRules.length}件）を反映します`
                      : "有効な社内規定がありません"}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {activeRules && activeRules.length > 0
                    ? `${policyTitles.join("・")}（テーマに関係するルールを一般論より優先して反映し、出典に条番号を表示）`
                    : "「社内規定」メニューで PDF を登録し、抽出したルールを確認して有効にすると、教材に自社のルールが反映されます。"}
                </p>
              </div>
              {activeRules && activeRules.length > 0 && (
                <Badge variant="success">
                  <CheckCircle2 className="size-3" />
                  適用中
                </Badge>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              OEM の生成では社内規定は使いません（各社の社内規定は、その会社の管理者の生成にだけ反映されます）。
            </p>
          )}

          {/* Free-text supplement */}
          <div>
            <label className="mb-2 block text-xs font-medium text-muted-foreground">
              AIへの追加指示・自社独自ルールの補足（任意）
            </label>
            <Textarea
              rows={2}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="例：我が社ではパスワードは15文字以上、JIPDECの最新動画の内容を反映させる、など"
            />
          </div>

          <div className="flex justify-end">
            <Button
              onClick={handleGenerate}
              disabled={loading || !resolvedKeyword}
              className="gap-2"
            >
              {loading ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  生成中...
                </>
              ) : (
                <>
                  {baseVersionId ? <Wand2 className="size-4" /> : <Sparkles className="size-4" />}
                  {baseVersionId ? "自社のルールを差し込む" : "スライド生成"}
                </>
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* この教材に反映される社内規定のルール（有効なものだけ） */}
      {!isOem && activeRules && activeRules.length > 0 && (
        <div className="border-b bg-muted/40 px-6 py-4">
          <details className="rounded-md border border-l-2 border-l-primary bg-card p-4">
            <summary className="cursor-pointer text-sm font-semibold">反映する社内規定のルール（{activeRules.length}件・一般論より優先）</summary>
            <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {activeRules.map((r, i) => (
                <li key={i} className="flex items-start gap-2 text-sm">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span>
                    <span className="font-medium">{r.category}：</span>
                    <span className="text-muted-foreground">
                      {r.value}（{r.policyTitle}
                      {r.articleRef && ` ${r.articleRef}`}）
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}

      {genError && !loading && (
        <p role="alert" className="mx-auto mt-6 max-w-2xl rounded-md border border-destructive/40 bg-destructive/5 px-4 py-2 text-sm text-destructive">
          {genError}
        </p>
      )}

      {/* Empty / loading state */}
      {!deck && (
        <div className="flex h-[60vh] flex-col items-center justify-center gap-6 text-center text-muted-foreground">
          {loading ? (
            <>
              {/* AI で教材を作っている間 */}
              <Mascot pose="face-thinking" size="md" />
              <div className="flex flex-col items-center gap-2" aria-live="polite">
                <Loader2 className="size-5 animate-spin text-primary/60" />
                <p className="font-heading text-sm font-medium text-foreground">{progressText(progress)}</p>
                <p className="text-xs text-muted-foreground">
                  「{resolvedKeyword}」の教材を AI が作成しています。1〜3分ほどかかります。この画面を開いたままお待ちください。
                </p>
                {usage && (
                  <p className="text-xs text-muted-foreground">{usage.limit === null ? `今月の生成：${usage.used} 回（上限なし）` : `今月の生成：${usage.used} / ${usage.limit} 回`}</p>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center gap-4">
              <div className="flex size-20 items-center justify-center rounded-md border border-dashed bg-muted/40 text-muted-foreground/50">
                <Presentation className="size-9" />
              </div>
              <div className="flex flex-col items-center gap-2">
                <p className="font-heading text-sm font-medium text-foreground/80">
                  ここに生成されたスライドが表示されます
                </p>
                <p className="max-w-sm text-sm text-muted-foreground">
                  上で教育テーマを選び、必要に応じて補足を入力してから
                  <span className="font-medium text-foreground/70">
                    「スライド生成」
                  </span>
                  を押してください。
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Split view */}
      {deck && slide && quiz && (
        <div className="grid grid-cols-1 gap-0 lg:grid-cols-2">
          {/* LEFT: learner-facing preview (dark theme) */}
          <section className="flex flex-col gap-4 border-r bg-muted/20 p-6">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                受講者プレビュー（本番同様）
              </span>
              <span className="text-xs text-muted-foreground">
                {current + 1} / {deck.slides.length}
              </span>
            </div>

            {/* Slide canvas (dark) */}
            <div className="min-h-[22rem] w-full rounded-md bg-slate-900 p-6 text-slate-100 shadow-lg ring-1 ring-black/20">
              <div className="flex h-full flex-col">
                <div className="mb-1 text-xs font-medium tracking-wider text-primary-bright/80 uppercase">
                  {deck.keyword} · 情報セキュリティ教育
                </div>
                <h2 className="mb-4 font-heading text-2xl font-bold leading-tight">
                  {slide.title || "（タイトル未入力）"}
                </h2>
                {/* 受講画面と同じ描き分け（箇条書き・手順・対比、強調語） */}
                <SlideBody slide={slide} />

              </div>
            </div>

            {/* Narration */}
            <div className="rounded-lg border border-slate-700 bg-slate-800/60 p-4 text-slate-200">
              <div className="mb-2 flex items-center gap-2 text-xs font-medium text-primary-bright">
                <span>🎙 講師ナレーション</span>
              </div>
              <p className="text-sm leading-relaxed text-slate-300">
                {slide.narration || "（ナレーション未入力）"}
              </p>
            </div>

            {/* Slide nav */}
            <div className="flex items-center justify-between">
              <Button
                variant="outline"
                size="sm"
                disabled={current === 0}
                onClick={() => setCurrent((c) => Math.max(0, c - 1))}
                className="gap-1"
              >
                <ChevronLeft className="size-4" />
                前へ
              </Button>
              <div className="flex gap-2">
                {deck.slides.map((_, i) => (
                  <button
                    key={i}
                    onClick={() => setCurrent(i)}
                    className={`size-2 rounded-full transition-colors ${
                      i === current ? "bg-primary" : "bg-muted-foreground/30"
                    }`}
                    aria-label={`スライド ${i + 1}`}
                  />
                ))}
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={current === deck.slides.length - 1}
                onClick={() =>
                  setCurrent((c) => Math.min(deck.slides.length - 1, c + 1))
                }
                className="gap-1"
              >
                次へ
                <ChevronRight className="size-4" />
              </Button>
            </div>

            {/* 動画でのプレビュー（V06）：編集中の内容をそのまま動画にする（書き出しはしない） */}
            <div className="flex flex-col gap-2 border-t pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">動画でのプレビュー（音声なし・長さは見積もり）</span>
                <Button variant="outline" size="sm" onClick={() => setShowVideo((v) => !v)}>
                  {showVideo ? "閉じる" : "動画で確認"}
                </Button>
              </div>
              {showVideo && <LessonVideoPreview deck={deck} />}
            </div>
          </section>

          {/* RIGHT: editor */}
          <section className="p-6">
            <Tabs defaultValue="slide">
              <TabsList>
                <TabsTrigger value="slide" className="gap-2">
                  <Pencil className="size-3.5" />
                  スライド編集
                </TabsTrigger>
                <TabsTrigger value="quiz" className="gap-2">
                  <ListChecks className="size-3.5" />
                  確認テスト
                </TabsTrigger>
              </TabsList>

              {/* Slide editor */}
              <TabsContent value="slide" className="mt-4 flex flex-col gap-4">
                <p className="text-xs text-muted-foreground">
                  現在表示中のスライド（{current + 1}枚目
                  {slide.section ? `・${SECTION_LABEL[slide.section]}` : ""}
                  ）を編集します。入力すると左のプレビューに即時反映されます。
                </p>
                {(() => {
                  const problems = slideTextProblems(slide);
                  return problems.length > 0 ? (
                    <ul role="status" className="rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-xs text-warning">
                      {problems.map((x) => (
                        <li key={x}>・{x}</li>
                      ))}
                    </ul>
                  ) : null;
                })()}

                <div>
                  <label className="mb-2 flex justify-between text-xs font-medium text-muted-foreground">
                    <span>タイトル</span>
                    <CharCounter value={slide.title} max={TEXT_LIMITS.titleChars} />
                  </label>
                  <Input
                    value={slide.title}
                    onChange={(e) => updateSlide("title", e.target.value)}
                    data-testid="edit-slide-title"
                  />
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-muted-foreground">
                    箇条書き（{TEXT_LIMITS.bullets.max}個まで・1つ{TEXT_LIMITS.bulletChars}字以内）
                  </label>
                  <div className="flex flex-col gap-2">
                    {slide.bullets.map((b, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">
                          {i + 1}.
                        </span>
                        <Input
                          value={b}
                          onChange={(e) => updateBullet(i, e.target.value)}
                        />
                        <CharCounter value={b} max={TEXT_LIMITS.bulletChars} />
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-2 flex justify-between text-xs font-medium text-muted-foreground">
                    <span>講師ナレーション（{TEXT_LIMITS.narration.target[0]}〜{TEXT_LIMITS.narration.target[1]}字が目安）</span>
                    <span className="tabular-nums">{charCount(slide.narration)}字</span>
                  </label>
                  <Textarea
                    rows={5}
                    value={slide.narration}
                    onChange={(e) => updateSlide("narration", e.target.value)}
                  />
                </div>

                <div>
                  <p className="mb-2 text-xs font-medium text-muted-foreground">出典（受講画面のスライドの下に表示）</p>
                  <ul className="flex flex-col gap-1">
                    {(slide.sources ?? []).map((src, i) => (
                      <li key={`${i}-${sourceName(src)}`} className="flex items-center gap-2 text-sm">
                        <span className="flex-1">{sourceName(src)}</span>
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => removeSource(i)}>
                          外す
                        </Button>
                      </li>
                    ))}
                    {(slide.sources ?? []).length === 0 && <li className="text-xs text-muted-foreground">（出典なし）</li>}
                  </ul>
                  <select
                    aria-label="公開資料を出典に追加"
                    value=""
                    onChange={(e) => addPublicSource(e.target.value)}
                    className="mt-2 h-8 w-full rounded-md border bg-background px-2 text-xs"
                  >
                    <option value="">＋ 公開資料を出典に追加…</option>
                    {PUBLIC_SOURCES.filter((p) => !(slide.sources ?? []).some((x) => x.kind === "public" && x.key === p.key)).map((p) => (
                      <option key={p.key} value={p.key}>
                        {sourceName(publicSource(p.key)!)}
                      </option>
                    ))}
                  </select>
                </div>
              </TabsContent>

              {/* Quiz editor */}
              <TabsContent value="quiz" className="mt-4 flex flex-col gap-4">
                <p className="text-xs text-muted-foreground">
                  受講後に出題される問題を確認・編集します（全{deck.quiz.length}問）。正解の選択肢はチェックで切り替えられます。
                  受講画面では、問題と選択肢の順番が受けるたびに入れ替わります。
                </p>

                <div className="flex flex-wrap gap-1" role="tablist" aria-label="問題を選ぶ">
                  {deck.quiz.map((_, i) => (
                    <button
                      key={i}
                      type="button"
                      role="tab"
                      aria-selected={i === quizIndex}
                      onClick={() => setQuizIndex(i)}
                      className={`h-7 min-w-9 rounded-md border px-2 text-xs ${
                        i === quizIndex ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted"
                      }`}
                    >
                      Q{i + 1}
                    </button>
                  ))}
                </div>

                <div>
                  <label htmlFor="quiz-category" className="mb-2 block text-xs font-medium text-muted-foreground">
                    カテゴリ（弱点分析に使います）
                  </label>
                  <select
                    id="quiz-category"
                    value={quiz.category ?? ""}
                    onChange={(e) => updateQuiz("category", e.target.value)}
                    className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                  >
                    <option value="">（未設定）</option>
                    {QUIZ_CATEGORIES.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-muted-foreground">
                    設問
                  </label>
                  <Textarea
                    rows={3}
                    value={quiz.question}
                    onChange={(e) => updateQuiz("question", e.target.value)}
                  />
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-muted-foreground">
                    選択肢（正解にチェック）
                  </label>
                  <div className="flex flex-col gap-2">
                    {quiz.options.map((o, i) => {
                      const isCorrect = quiz.answer_index === i;
                      return (
                        <div key={i} className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setCorrectAnswer(i)}
                            className={`flex size-7 shrink-0 items-center justify-center rounded-md border transition-colors ${
                              isCorrect
                                ? "border-success bg-success text-white"
                                : "border-input text-transparent hover:border-success/60"
                            }`}
                            aria-label={`選択肢${i + 1}を正解にする`}
                          >
                            <CheckCircle2 className="size-4" />
                          </button>
                          <div className="flex flex-1 flex-col gap-1">
                            <Input
                              value={o}
                              onChange={(e) => updateQuizOption(i, e.target.value)}
                            />
                            <Input
                              value={quiz.option_explanations?.[i] ?? ""}
                              onChange={(e) => updateOptionExplanation(i, e.target.value)}
                              placeholder="この選択肢の解説（選んだ受講者に表示）"
                              aria-label={`選択肢${i + 1}の解説`}
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    現在の正解：選択肢 {quiz.answer_index + 1}
                  </p>
                </div>

                <div>
                  <label className="mb-2 block text-xs font-medium text-muted-foreground">
                    全体の解説（合格した受講者に表示）
                  </label>
                  <Textarea
                    rows={3}
                    value={quiz.explanation ?? ""}
                    onChange={(e) => updateQuiz("explanation", e.target.value)}
                  />
                </div>
              </TabsContent>
            </Tabs>

            {/* 保存・承認（T14）：下書きとして保存 → 承認すると配信できる */}
            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t pt-4">
              <div className="text-xs text-muted-foreground">
                {approved ? (
                  <>
                    <Badge variant="success">
                      <CheckCircle2 className="size-3" />
                      {isOem ? `第${approved.versionNo}版を各社に提供済み` : `第${approved.versionNo}版を承認済み`}
                    </Badge>
                    <span className="ml-2">
                      {isOem ? "各社の教材ライブラリに「未承認（運営提供）」として並びます。各社の管理者が承認すると配信できます。" : "配信できます。教材ライブラリにも表示されます。"}
                    </span>
                    {renderNote && (
                      <p role="status" className={`mt-1 ${renderNote.ok ? "text-muted-foreground" : "text-destructive"}`}>
                        {renderNote.text}
                      </p>
                    )}
                  </>
                ) : isSaved ? (
                  <>
                    <Badge variant="info">第{saved!.versionNo}版の下書きを保存済み</Badge>
                    <span className="ml-2">
                      {isOem
                        ? "内容を確認したら「各社に提供」してください。提供するまで各社からは見えません。"
                        : "内容を確認したら「承認」してください。承認するまで配信できません。"}
                    </span>
                  </>
                ) : (
                  <>
                    <Badge variant="muted">{saved ? "未保存の変更あり" : "未保存"}</Badge>
                    <span className="ml-2">
                      {opened?.status === "approved" && !saved
                        ? `保存すると第${opened.versionNo + 1}版の下書きになります（承認済みの第${opened.versionNo}版と受講記録はそのまま残ります）。`
                        : isOem
                          ? "保存すると監修教材ライブラリに下書きとして入ります（各社からは見えません）。"
                          : "保存すると下書きになります。"}
                    </span>
                  </>
                )}
                {saveError && (
                  <p role="alert" className="mt-1 text-destructive">
                    {saveError}
                  </p>
                )}
              </div>
              {
                <div className="flex flex-wrap items-center gap-2">
                  {approved ? (
                    <>
                      <Link href="/admin/courses">
                        <Button variant="outline" className="gap-2">
                          <FolderOpen className="size-4" />
                          {isOem ? "監修教材ライブラリへ" : "教材ライブラリへ"}
                        </Button>
                      </Link>
                      {!isOem && (
                        <Button onClick={() => setDistOpen(true)} className="gap-2">
                          <Send className="size-4" />
                          配信設定
                        </Button>
                      )}
                    </>
                  ) : (
                    <>
                      <Button onClick={handleSave} disabled={publishing || isSaved} variant={isSaved ? "outline" : "default"} className="gap-2">
                        {publishing && !isSaved ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
                        {isSaved ? "保存済み" : "下書きとして保存"}
                      </Button>
                      <Button
                        onClick={handleApprove}
                        disabled={publishing || !isSaved}
                        className="gap-2 bg-success text-white hover:bg-success/90"
                        title={isSaved ? undefined : "先に下書きとして保存してください"}
                      >
                        {publishing && isSaved ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
                        {isOem
                          ? output === "slides"
                            ? "各社に提供"
                            : "各社に提供し、動画を書き出す"
                          : output === "slides"
                            ? "承認して配信できるようにする"
                            : "承認して動画を書き出す"}
                      </Button>
                    </>
                  )}
                </div>
              }
            </div>
          </section>
        </div>
      )}

      {/* Distribution settings modal (opens automatically after publishing) */}
      <DistributionModal
        open={distOpen}
        onOpenChange={setDistOpen}
        courseTitle={deck?.title ?? deck?.keyword ?? ""}
        courseSlug={approved?.slug ?? null}
      />
    </div>
  );
}

/** 文字数と上限。超えたら警告色 */
function CharCounter({ value, max }: { value: string; max: number }) {
  const n = charCount(value);
  return (
    <span className={`shrink-0 text-xs tabular-nums ${n > max ? "font-medium text-destructive" : "text-muted-foreground"}`}>
      {n}/{max}
    </span>
  );
}
