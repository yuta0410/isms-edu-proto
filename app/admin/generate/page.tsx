"use client";

import { useState } from "react";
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
  FileText,
  UploadCloud,
  X,
  ScrollText,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { DistributionModal } from "@/components/distribution-modal";
import { PUBLIC_SOURCES, publicSource, sourceLabel } from "@/lib/sources";
import { SlideBody } from "@/components/slide-body";
import { COURSES } from "@/constants/courses";
import {
  POLICY_PROFILES,
  SAMPLE_POLICIES,
  POLICY_ANALYSIS_STEPS,
  getSlideHighlight,
  getTenantPolicy,
} from "@/constants/local-rules";
import { charCount, QUIZ_CATEGORIES, SECTION_LABEL, slideTextProblems, TEXT_LIMITS } from "@/lib/deck-rules";
import type { SlideDeck } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

// Hybrid input: a curated set of common ISMS topics + a free-text option.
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
  | { type: "started"; used: number; limit: number }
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
const POLICY_STEP_DURATION = 850; // ms per policy-extraction message

export default function GeneratePage() {
  const { isOem, tenantId } = useWorkspace();
  const [topic, setTopic] = useState<string>("personal-info");
  const [customKeyword, setCustomKeyword] = useState("");
  const [instruction, setInstruction] = useState("");
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [usage, setUsage] = useState<{ used: number; limit: number } | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [deck, setDeck] = useState<SlideDeck | null>(null);
  const [current, setCurrent] = useState(0);
  const [quizIndex, setQuizIndex] = useState(0);
  const [publishing, setPublishing] = useState(false);
  const [added, setAdded] = useState(false);
  const [distOpen, setDistOpen] = useState(false);

  // --- 社内規定PDF（ローカルルール）---
  const [policyId, setPolicyId] = useState<string>(""); // "" = none, "d", "e"
  const [policyAnalyzing, setPolicyAnalyzing] = useState(false);
  const [policyAnalyzed, setPolicyAnalyzed] = useState(false);
  const [policyStep, setPolicyStep] = useState(0);

  // OEM: the consultant picks any sample/tenant policy to demo.
  // Tenant: the company's registered policy is applied automatically.
  const selectedPolicy = isOem
    ? policyId
      ? POLICY_PROFILES[policyId]
      : null
    : getTenantPolicy(tenantId);
  const showExtractedRules = isOem
    ? Boolean(selectedPolicy) && policyAnalyzed && !policyAnalyzing
    : Boolean(selectedPolicy);

  const selectedTopic =
    TOPIC_OPTIONS.find((t) => t.value === topic) ?? TOPIC_OPTIONS[0];
  const isOther = topic === "other";
  // The keyword sent to the pipeline: preset term, or the free-text entry.
  const resolvedKeyword = isOther ? customKeyword.trim() : selectedTopic.keyword;

  // Simulate parsing & extracting local rules from the selected policy PDF.
  function handleSelectPolicy(id: string) {
    setPolicyId(id);
    setPolicyAnalyzed(false);
    if (!id) {
      setPolicyAnalyzing(false);
      return;
    }
    setPolicyAnalyzing(true);
    setPolicyStep(0);
    const timer = setInterval(() => {
      setPolicyStep((s) => Math.min(s + 1, POLICY_ANALYSIS_STEPS.length - 1));
    }, POLICY_STEP_DURATION);
    setTimeout(() => {
      clearInterval(timer);
      setPolicyAnalyzing(false);
      setPolicyAnalyzed(true);
    }, POLICY_ANALYSIS_STEPS.length * POLICY_STEP_DURATION + 250);
  }

  function clearPolicy() {
    setPolicyId("");
    setPolicyAnalyzing(false);
    setPolicyAnalyzed(false);
  }

  async function handleGenerate() {
    if (!resolvedKeyword || loading) return;
    setLoading(true);
    setProgress(null);
    setGenError(null);
    setDeck(null);
    setAdded(false);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: resolvedKeyword, instruction: instruction.trim() || undefined }),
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
          const ev = JSON.parse(line) as Progress | { type: "done"; deck: SlideDeck } | { type: "error"; error: string };
          if (ev.type === "done") {
            setDeck(ev.deck);
            setCurrent(0);
            setQuizIndex(0);
            if (selectedPolicy) setPolicyAnalyzed(true);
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

  async function handlePublish() {
    if (!deck) return;
    setPublishing(true);
    try {
      // Simulate appending the reviewed deck to the existing course catalog.
      // In production: persist to Supabase, then it appears in constants/courses.
      // await supabase.from("courses").insert({
      //   title: deck.keyword,
      //   keyword: deck.keyword,
      //   slides: deck.slides,
      //   quiz: deck.quiz,
      // });
      await new Promise((r) => setTimeout(r, 700));
      setAdded(true);
      // 追加したらすぐ配信設定を開く（配信は各社の管理者だけ。OEM は配信しない）
      if (!isOem) setDistOpen(true);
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
                : "自社規定を反映したISMS教育コンテンツ作成"}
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

      {/* Hybrid input: topic selection + free-text supplement */}
      <div className="border-b bg-muted/30 px-6 py-4">
        <div className="flex flex-col gap-4">
          {/* Topic selection (radio-style choices) */}
          <div>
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
                placeholder="例：クリアデスク・クリアスクリーン、情報資産の分類 など"
                onKeyDown={(e) => e.key === "Enter" && handleGenerate()}
                className="mt-2"
              />
            )}
          </div>

          {/* 社内規定（ローカルルール）: テナントは自社規定を自動適用 */}
          {!isOem ? (
            <div className="flex items-center gap-4 rounded-md border border-l-2 border-l-primary p-4">
              <ScrollText className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {selectedPolicy
                    ? "自社の社内規定を自動適用します"
                    : "社内規定が未登録です"}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {selectedPolicy
                    ? `${selectedPolicy.file_name}（一般論より優先してAIが反映）`
                    : "「社内規定」メニューからPDFを登録すると、教材に自社ルールが反映されます。"}
                </p>
              </div>
              {selectedPolicy && (
                <Badge variant="success">
                  <CheckCircle2 className="size-3" />
                  適用中
                </Badge>
              )}
            </div>
          ) : (
          <div className="flex flex-col gap-4 rounded-md border border-dashed border-input bg-card p-4">
            <div className="flex items-center gap-4">
              <UploadCloud className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  社内規定PDF（ローカルルール）の学習
                </p>
                <p className="text-xs text-muted-foreground">
                  アップロードした自社規定を、一般論（IPA）より優先してAIが適用します。
                  プロトタイプではサンプル規定を選択できます。
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <label className="sr-only" htmlFor="policy-file">
                サンプル規定ファイル
              </label>
              <select
                id="policy-file"
                value={policyId}
                onChange={(e) => handleSelectPolicy(e.target.value)}
                className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:max-w-xs dark:bg-input/30"
              >
                <option value="">サンプル規定ファイルを選択...</option>
                {SAMPLE_POLICIES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>

              {selectedPolicy && (
                <div className="flex min-w-0 items-center gap-2 text-sm">
                  <FileText className="size-4 shrink-0 text-destructive" />
                  <span className="truncate text-muted-foreground">
                    {selectedPolicy.file_name}
                  </span>
                  {policyAnalyzing ? (
                    <span className="flex shrink-0 items-center gap-2 text-xs text-primary">
                      <Loader2 className="size-3.5 animate-spin" />
                      {POLICY_ANALYSIS_STEPS[policyStep]}
                    </span>
                  ) : policyAnalyzed ? (
                    <Badge variant="success">
                      <CheckCircle2 className="size-3" />
                      抽出完了
                    </Badge>
                  ) : null}
                  <button
                    type="button"
                    onClick={clearPolicy}
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    aria-label="社内規定を解除"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>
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
                  <Sparkles className="size-4" />
                  スライド生成
                </>
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* AIが抽出した独自ルール（優先適用）— 解析完了後にフワッと表示 */}
      {selectedPolicy && showExtractedRules && (
        <div className="border-b bg-muted/40 px-6 py-4 duration-300 animate-in fade-in slide-in-from-top-2">
          <div className="rounded-md border border-l-2 border-l-primary bg-card p-4">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-2 font-heading text-sm font-semibold">
                🔍 AIが抽出した独自ルール（優先適用）
              </span>
              <Badge variant="info">
                {isOem ? selectedPolicy.company : "自社規定"} /{" "}
                {selectedPolicy.file_name}
              </Badge>
              <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                💡 一般論（IPA）に優先して適用
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {selectedPolicy.rules.map((r) => (
                <div
                  key={r.label}
                  className="flex items-start gap-2 rounded-md border border-l-2 border-l-primary px-4 py-2 text-sm"
                >
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span>
                    <span className="font-medium">{r.label}：</span>
                    <span className="text-muted-foreground">{r.value}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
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
              <Loader2 className="size-12 animate-spin text-primary/60" />
              <div className="flex flex-col items-center gap-2" aria-live="polite">
                <p className="font-heading text-sm font-medium text-foreground">{progressText(progress)}</p>
                <p className="text-xs text-muted-foreground">
                  「{resolvedKeyword}」の教材を AI が作成しています。1〜3分ほどかかります。この画面を開いたままお待ちください。
                </p>
                {usage && (
                  <p className="text-xs text-muted-foreground">今月の生成：{usage.used} / {usage.limit} 回</p>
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
                  {deck.keyword} · ISMS 教育
                </div>
                <h2 className="mb-4 font-heading text-2xl font-bold leading-tight">
                  {slide.title || "（タイトル未入力）"}
                </h2>
                {/* 受講画面と同じ描き分け（箇条書き・手順・対比、強調語） */}
                <SlideBody slide={slide} />

                {/* 一般論(IPA) × 自社規定 のハイブリッド適用ハイライト */}
                {(() => {
                  const slideText = `${slide.title} ${slide.bullets.join(
                    " "
                  )} ${slide.narration}`;
                  const hl = getSlideHighlight(slideText, selectedPolicy);
                  if (!hl) return null;
                  return hl.applied ? (
                    <div className="mt-4 rounded-lg border border-primary/30 bg-primary-bright/10 p-4">
                      <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                        💡 自社規定を適用済み
                      </span>
                      <p className="mt-2 text-sm font-semibold leading-snug text-primary-bright">
                        {hl.text}
                      </p>
                    </div>
                  ) : (
                    <div className="mt-4 rounded-lg border border-slate-700 bg-slate-800/60 p-4">
                      <p className="text-sm leading-snug text-slate-300">
                        {hl.text}
                      </p>
                    </div>
                  );
                })()}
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
                      <li key={`${src.kind}-${src.title}`} className="flex items-center gap-2 text-sm">
                        <span className="flex-1">{sourceLabel(src)}</span>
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
                        {sourceLabel(publicSource(p.key)!)}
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

            {/* Publish / add to catalog */}
            <div className="mt-6 flex items-center justify-between gap-4 border-t pt-4">
              <div className="text-xs text-muted-foreground">
                {added ? (
                  <>
                    <Badge variant="success">
                      <CheckCircle2 className="size-3" />
                      教材リストに追加済み
                    </Badge>
                    <span className="ml-2">
                      受講画面の教材一覧に表示されます。
                    </span>
                  </>
                ) : (
                  <>
                    <Badge variant="muted">下書き</Badge>
                    <span className="ml-2">
                      現在の公開教材：{COURSES.length} 件。確認後に追加してください。
                    </span>
                  </>
                )}
              </div>
              {added ? (
                <div className="flex items-center gap-2">
                  <Link href="/learn/login">
                    <Button variant="outline" className="gap-2">
                      受講画面で確認する
                    </Button>
                  </Link>
                  {!isOem && (
                    <Button onClick={() => setDistOpen(true)} className="gap-2">
                      <Send className="size-4" />
                      配信設定
                    </Button>
                  )}
                </div>
              ) : (
                <Button
                  onClick={handlePublish}
                  disabled={publishing}
                  className="gap-2 bg-success text-white hover:bg-success/90"
                >
                  {publishing ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="size-4" />
                  )}
                  確認OK：既存の教材リストに追加する
                </Button>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Distribution settings modal (opens automatically after publishing) */}
      <DistributionModal
        open={distOpen}
        onOpenChange={setDistOpen}
        courseTitle={deck?.keyword ?? ""}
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
