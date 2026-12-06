"use server";

import { revalidatePath } from "next/cache";

import { linkGeneration } from "@/lib/dal/ai-generations";
import { recordAudit } from "@/lib/dal/audit";
import { requireDalContext } from "@/lib/dal/context";
import { approveProvidedCourse, discardDraft, getVersion, type OutputKind, saveDraft, setStandardProvided, type VersionInfo } from "@/lib/dal/courses";
import { approveAndRequestRender, listRenderJobs, renderAvailable, requestRender, retryDueRenderJobs, type RenderJobRow } from "@/lib/dal/render-jobs";
import { listVersionVideos, type VideoInfo } from "@/lib/dal/videos";
import { QUIZ_CATEGORIES } from "@/lib/deck-rules";
import { toSources } from "@/lib/sources";
import type { QuizCategory, SlideDeck, SlideLayout, SlideSection } from "@/lib/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECTIONS: SlideSection[] = ["intro", "incident", "risk", "rule", "company_rule", "summary"];
const LAYOUTS: SlideLayout[] = ["bullets", "flow", "compare"];

const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const texts = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.slice(0, n).map((x) => text(x, max)) : []);

/** 画面から届いた教材を、保存してよい形に整える（形が大きく崩れていれば null） */
function cleanDeck(raw: unknown): SlideDeck | null {
  const d = (raw ?? {}) as Record<string, unknown>;
  const slides = Array.isArray(d.slides) ? d.slides.slice(0, 20) : [];
  const quiz = Array.isArray(d.quiz) ? d.quiz.slice(0, 15) : [];
  if (slides.length === 0 || quiz.length === 0) return null;
  const deck: SlideDeck = {
    keyword: text(d.keyword, 100) || text(d.title, 100),
    title: text(d.title, 100) || text(d.keyword, 100),
    description: text(d.description, 300),
    estimated_minutes: Math.min(Math.max(Number(d.estimated_minutes) || 10, 1), 180),
    slides: slides.map((x) => {
      const s = (x ?? {}) as Record<string, unknown>;
      return {
        title: text(s.title, 60),
        bullets: texts(s.bullets, 6, 80).filter(Boolean),
        narration: text(s.narration, 1000),
        ...(LAYOUTS.includes(s.layout as SlideLayout) ? { layout: s.layout as SlideLayout } : {}),
        ...(typeof s.visual === "string" ? { visual: text(s.visual, 40) } : {}),
        ...(Array.isArray(s.emphasis) ? { emphasis: texts(s.emphasis, 5, 40).filter(Boolean) } : {}),
        ...(SECTIONS.includes(s.section as SlideSection) ? { section: s.section as SlideSection } : {}),
        sources: toSources(s.sources).slice(0, 8),
      };
    }),
    quiz: quiz.map((x) => {
      const q = (x ?? {}) as Record<string, unknown>;
      const options = texts(q.options, 6, 200);
      const ai = Number(q.answer_index);
      const oe = Array.isArray(q.option_explanations) ? texts(q.option_explanations, 6, 400) : null;
      return {
        question: text(q.question, 400),
        options,
        answer_index: Number.isInteger(ai) && ai >= 0 && ai < options.length ? ai : 0,
        ...(text(q.explanation, 800) ? { explanation: text(q.explanation, 800) } : {}),
        ...(oe && oe.length === options.length ? { option_explanations: oe } : {}),
        ...(QUIZ_CATEGORIES.some((c) => c.key === q.category) ? { category: q.category as QuizCategory } : {}),
      };
    }),
  };
  if (deck.slides.some((s) => !s.title) || deck.quiz.some((q) => !q.question || q.options.length < 2)) return null;
  return deck;
}

export type SaveResult = { ok: true; courseId: string; versionId: string; versionNo: number } | { ok: false; error: string };

/**
 * 下書きとして保存する。courseId があればその教材の改訂（次の版の下書き）、なければ新しい教材。
 * generationId があれば生成履歴に版を書き込み、sourceVersionId があれば元にした標準教材の系譜を残す
 */
export async function saveDraftAction(input: {
  courseId: string | null;
  deck: SlideDeck;
  generationId?: string | null;
  sourceVersionId?: string | null;
  changeNote?: string;
  /** 作るときに選んだもの（スライド／動画／スライドと動画） */
  outputKind?: string;
}): Promise<SaveResult> {
  const deck = cleanDeck(input?.deck);
  if (!deck) return { ok: false, error: "スライドと確認テストの内容が足りません（タイトル・問題文・選択肢2つ以上が必要です）" };
  const courseId = input?.courseId && UUID.test(input.courseId) ? input.courseId : null;
  const generationId = input?.generationId && UUID.test(input.generationId) ? input.generationId : null;
  const sourceVersionId = input?.sourceVersionId && UUID.test(input.sourceVersionId) ? input.sourceVersionId : null;
  const ctx = await requireDalContext();
  const res = await saveDraft(ctx, {
    courseId,
    deck,
    sourceVersionId: courseId ? null : sourceVersionId,
    generatedBy: generationId ? "ai" : "manual",
    changeNote: text(input?.changeNote, 200) || (courseId ? "改訂" : sourceVersionId ? "標準教材に自社規定を差し込み" : "AI で生成"),
    ...(["slides", "video", "both"].includes(String(input?.outputKind)) ? { outputKind: input.outputKind as OutputKind } : {}),
  });
  if (res.ok && generationId) await linkGeneration(ctx, generationId, res.versionId);
  revalidatePath("/admin/courses");
  return res;
}

/**
 * 下書きの版を承認する（配信できるようになる。以後この版の中身は変えられない）。
 * 作るときに「動画」「スライドと動画」を選んでいた版は、承認に続けて動画の書き出しを依頼する
 * （運営が標準教材を承認したときは全社共通の動画）。render は書き出しの依頼の結果
 */
export async function approveVersionAction(
  versionId: string,
): Promise<{ ok: boolean; error?: string; slug?: string; render?: { ok: boolean; error?: string } }> {
  if (!UUID.test(String(versionId))) return { ok: false, error: "版が見つかりません" };
  const ctx = await requireDalContext();
  const res = await approveAndRequestRender(ctx, versionId);
  revalidatePath("/admin/courses");
  if (!res.ok) return { ok: false, error: res.error };
  const v = await getVersion(ctx, versionId);
  await recordAudit(ctx, {
    // 運営が標準教材を承認する＝各社に提供する（0021）
    action: v?.scope === "standard" ? "standard_course.provide" : "course_version.approve",
    targetType: "course_version",
    targetId: versionId,
    metadata: { course_slug: v?.courseSlug ?? null, title: v?.deck.title ?? null, version_no: v?.versionNo ?? null, scope: v?.scope ?? null },
  });
  if (res.render?.ok) {
    await recordAudit(ctx, {
      action: "video.render_request",
      targetType: "course_version",
      targetId: versionId,
      metadata: { job_id: res.render.jobId, status: res.render.status },
    });
  }
  return {
    ok: true,
    slug: v?.courseSlug,
    ...(res.render ? { render: { ok: res.render.ok && !res.render.error, ...(res.render.error ? { error: res.render.error } : {}) } } : {}),
  };
}

/** 運営：標準教材の提供を取り消す・もう一度提供する */
export async function setStandardProvidedAction(courseId: string, provided: boolean): Promise<{ ok: boolean; error?: string }> {
  if (!UUID.test(String(courseId))) return { ok: false, error: "教材が見つかりません" };
  const ctx = await requireDalContext();
  const res = await setStandardProvided(ctx, courseId, provided === true);
  if (res.ok) {
    await recordAudit(ctx, {
      action: provided ? "standard_course.provide" : "standard_course.withdraw",
      targetType: "course",
      targetId: courseId,
      metadata: { again: provided === true },
    });
  }
  revalidatePath("/admin/courses");
  return res;
}

/** 会社の管理者：運営提供の標準教材の今の版を承認する（会社ごと。承認すると配信できる） */
export async function approveProvidedAction(versionId: string): Promise<{ ok: boolean; error?: string; approvedAt?: string }> {
  if (!UUID.test(String(versionId))) return { ok: false, error: "版が見つかりません" };
  const ctx = await requireDalContext();
  const res = await approveProvidedCourse(ctx, versionId);
  revalidatePath("/admin/courses");
  if (!res.ok) return { ok: false, error: res.error };
  if (res.created) {
    const v = await getVersion(ctx, versionId);
    await recordAudit(ctx, {
      action: "standard_course.approve",
      targetType: "course_version",
      targetId: versionId,
      metadata: { course_slug: v?.courseSlug ?? null, title: v?.deck.title ?? null, version_no: v?.versionNo ?? null, supervision: v?.supervision ?? null },
    });
  }
  return { ok: true, approvedAt: res.approvedAt };
}

export async function discardDraftAction(versionId: string): Promise<{ ok: boolean }> {
  if (!UUID.test(String(versionId))) return { ok: false };
  const ok = await discardDraft(await requireDalContext(), versionId).catch(() => false);
  revalidatePath("/admin/courses");
  return { ok };
}

/** 版の中身（編集・改訂・差し込み・書き出しに使う） */
export async function getVersionAction(versionId: string): Promise<VersionInfo | null> {
  if (!UUID.test(String(versionId))) return null;
  return getVersion(await requireDalContext(), versionId);
}

/** 版の書き出した動画（V06・V08。会社の管理者には自社の動画と共通の動画だけ。URL は期限付き） */
export async function getVersionVideosAction(versionId: string): Promise<VideoInfo[]> {
  if (!UUID.test(String(versionId))) return [];
  return listVersionVideos(await requireDalContext(), versionId);
}

/**
 * 承認済みの今の版から動画を書き出す（「動画にする」）。スライドと同じ版を使い、AI は使わない。
 * 会社の管理者はプランの「動画の生成」が必要。同じ会社で同時に書き出すのは1本まで（DB が確かめる）
 */
export async function requestRenderAction(versionId: string): Promise<{ ok: boolean; error?: string; jobId?: string; status?: string }> {
  if (!UUID.test(String(versionId))) return { ok: false, error: "版が見つかりません" };
  const ctx = await requireDalContext();
  const res = await requestRender(ctx, versionId);
  revalidatePath("/admin/courses");
  if (!res.ok) return res;
  await recordAudit(ctx, {
    action: "video.render_request",
    targetType: "course_version",
    targetId: versionId,
    metadata: { job_id: res.jobId, status: res.status },
  });
  return { ok: true, jobId: res.jobId, status: res.status, ...(res.error ? { error: res.error } : {}) };
}

/** 版の書き出しの依頼の状態（新しい順）と、書き出しを使える設定か */
export async function listRenderJobsAction(versionId: string): Promise<{ available: boolean; jobs: RenderJobRow[] }> {
  if (!UUID.test(String(versionId))) return { available: false, jobs: [] };
  const ctx = await requireDalContext();
  // 順番待ちで、依頼し直す時刻を過ぎたものがあれば、ここでも依頼し直す（定期実行を待たずに進める）
  await retryDueRenderJobs();
  return { available: renderAvailable(), jobs: await listRenderJobs(ctx, versionId) };
}
