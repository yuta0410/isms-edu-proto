/**
 * 受講者本人のデータ。RLS により、本人の受講記録・本人に配信された教材だけが見える。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext } from "@/lib/db";
import type { LearnerContext } from "@/lib/learner/session";
import { DEFAULT_PASS_RATE } from "@/lib/deck-rules";
import { toSources } from "@/lib/sources";
import type { Course, Slide, SlideLayout } from "@/lib/types";

import { readDeliveryVideo, type VideoInfo } from "./videos";

export interface MyEnrollment {
  delivery_id: string;
  title: string;
  due_on: string; // YYYY-MM-DD
  estimated_minutes: number;
  status: "not_started" | "in_progress" | "completed";
  completed_at: string | null;
}

export async function listMyEnrollments(ctx: LearnerContext): Promise<MyEnrollment[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<MyEnrollment & Record<string, unknown>>(sql`
      select d.id as delivery_id, d.title, to_char(d.due_on, 'YYYY-MM-DD') as due_on,
             c.estimated_minutes, e.status,
             to_char(e.completed_at at time zone 'Asia/Tokyo', 'YYYY-MM-DD') as completed_at
        from public.enrollments e
        join public.deliveries d on d.id = e.delivery_id
        join public.course_versions v on v.id = d.course_version_id
        join public.courses c on c.id = v.course_id
       where d.status in ('active', 'closed')
       order by (e.status = 'completed'), d.due_on, d.title`),
  );
  return rows;
}

const LAYOUTS: SlideLayout[] = ["bullets", "flow", "compare"];

function toStrings(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;
}

/** 受講の進み具合（続きから開く・修了証に使う） */
export interface MyProgress {
  status: MyEnrollment["status"];
  /** 見たスライド（1始まりの番号） */
  viewed: number[];
  lastSlideIndex: number;
  completedAt: string | null; // ISO
  certificateNo: string;
  /** 会社の合格基準（正答率 %。T11） */
  passRate: number;
  /** 最後に受けたテストの正答率（%。未受験は null） */
  scoreRate: number | null;
  /** 配信が受付中か（終了した配信は見られるが、記録はしない） */
  open: boolean;
  /** 受講形式（配信ごとに管理者が選ぶ。V07） */
  mode: "slides" | "video";
  /** 動画の視聴済みの範囲（続きから再生する。差し替わった動画の範囲は渡さない） */
  videoRanges: [number, number][];
  /** 動画を最後まで見たか（サーバーで判定した結果） */
  videoCompleted: boolean;
}

function toRanges(v: unknown): [number, number][] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((r) =>
    Array.isArray(r) && r.length === 2 && r.every((n) => Number.isFinite(Number(n))) ? [[Number(r[0]), Number(r[1])] as [number, number]] : [],
  );
}

/**
 * 配信1件分の教材（スライド・テスト）。本人が対象でなければ null。
 * テストの正解はブラウザに渡さない（answer_index は -1。採点は app.learner_submit_quiz）
 */
/**
 * 動画の再生用 URL を取り直す（署名付き URL の期限の前に画面が呼ぶ）。自分の配信で、動画の受講形式のときだけ。
 * 動画が差し替えられていたら id が変わる（画面は開き直しを促す）
 */
export async function refreshMyVideoUrl(ctx: LearnerContext, deliveryId: string): Promise<{ id: string; url: string } | null> {
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{ version_id: string; tenant_id: string }>(sql`
      select d.course_version_id as version_id, d.tenant_id
        from public.deliveries d join public.enrollments e on e.delivery_id = d.id
       where d.id = ${deliveryId} and d.status in ('active', 'closed') and d.learning_mode = 'video'`);
    if (!rows[0]) return null;
    const v = await readDeliveryVideo(tx, rows[0].version_id, rows[0].tenant_id);
    return v?.url ? { id: v.id, url: v.url } : null;
  });
}

export async function getMyCourse(
  ctx: LearnerContext,
  deliveryId: string,
): Promise<{ course: Course; progress: MyProgress; video: VideoInfo | null } | null> {
  return withDbContext(ctx.db, async (tx) => {
    const head = await tx.execute<{
      version_id: string; slug: string; title: string; description: string; keyword: string;
      estimated_minutes: number; status: MyEnrollment["status"]; enrollment_id: string; last_slide_index: number;
      completed_at: Date | null; open: boolean; pass_rate: number; score_rate: number | null; attempt_count: number;
      learning_mode: "slides" | "video"; tenant_id: string; video_id: string | null; video_ranges: unknown; video_completed_at: Date | null;
    }>(sql`
      select v.id as version_id, c.slug, d.title, c.description, c.keyword, c.estimated_minutes, e.status,
             e.id as enrollment_id, e.last_slide_index, e.completed_at, (d.status = 'active') as open,
             (select t.pass_rate from public.tenants t where t.id = e.tenant_id) as pass_rate, e.score_rate, e.attempt_count,
             d.learning_mode, d.tenant_id, e.video_id, e.video_ranges, e.video_completed_at
        from public.deliveries d
        join public.enrollments e on e.delivery_id = d.id
        join public.course_versions v on v.id = d.course_version_id
        join public.courses c on c.id = v.course_id
       where d.id = ${deliveryId} and d.status in ('active', 'closed')`);
    const h = head.rows[0];
    if (!h) return null;
    const slides = await tx.execute<{ title: string; bullets: string[]; narration: string; layout: string | null; visual: unknown; emphasis: unknown; sources: unknown }>(
      sql`select title, bullets, narration, layout, visual, emphasis, sources from public.slides
           where course_version_id = ${h.version_id} order by position`,
    );
    const viewed = await tx.execute<{ i: number }>(
      sql`select distinct slide_index::int as i from public.learning_events
           where enrollment_id = ${h.enrollment_id} and event_type = 'slide_view' order by 1`,
    );
    // 正解・解説は渡さない（解説から正解が分かるため。採点後に app.learner_submit_quiz が返す）
    const quizzes = await tx.execute<{ question: string; options: string[] }>(
      sql`select question, options from public.quizzes
           where course_version_id = ${h.version_id} order by position`,
    );
    // 動画の配信なら、その会社で使う動画（会社の動画、なければ共通の動画）。動画がなくなっていたらスライドで受講する
    const video = h.learning_mode === "video" ? await readDeliveryVideo(tx, h.version_id, h.tenant_id) : null;
    const course: Course = {
      id: h.slug,
      title: h.title,
      description: h.description,
      estimated_minutes: h.estimated_minutes,
      keyword: h.keyword,
      slides: slides.rows.map((s): Slide => ({
        title: s.title,
        bullets: s.bullets,
        narration: s.narration,
        layout: LAYOUTS.includes(s.layout as SlideLayout) ? (s.layout as SlideLayout) : undefined,
        visual:
          typeof s.visual === "string"
            ? s.visual
            : typeof (s.visual as { key?: unknown } | null)?.key === "string"
              ? (s.visual as { key: string }).key
              : undefined,
        emphasis: toStrings(s.emphasis),
        sources: toSources(s.sources),
      })),
      quiz: quizzes.rows.map((q) => ({
        question: q.question,
        options: q.options,
        answer_index: -1,
      })),
    };
    return {
      course,
      progress: {
        status: h.status,
        viewed: viewed.rows.map((r) => Number(r.i)),
        lastSlideIndex: Number(h.last_slide_index),
        completedAt: h.completed_at ? new Date(h.completed_at).toISOString() : null,
        certificateNo: `CERT-${h.enrollment_id.replace(/-/g, "").slice(0, 12).toUpperCase()}`,
        open: h.open,
        passRate: Number(h.pass_rate ?? DEFAULT_PASS_RATE),
        scoreRate: Number(h.attempt_count) > 0 && h.score_rate !== null ? Number(h.score_rate) : null,
        mode: video ? "video" : "slides",
        videoRanges: video && h.video_id === video.id ? toRanges(h.video_ranges) : [],
        videoCompleted: h.video_completed_at !== null,
      },
      video,
    };
  });
}

/** DB の関数が返した理由（日本語）を画面に出す。想定外のエラーはコードだけログに残す */
function learnerError(e: unknown, fallback: string): string {
  const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = err?.cause?.code ?? err?.code;
  const message = err?.cause?.message ?? err?.message;
  if (code && ["42501", "22023", "P0001"].includes(code) && message) return message;
  console.error("[learn] 記録に失敗", code ?? "unknown");
  return fallback;
}

/** スライドを見た記録（1始まりの番号・滞在秒数） */
export async function recordSlideView(
  ctx: LearnerContext,
  deliveryId: string,
  slideIndex: number,
  durationSec: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await withDbContext(ctx.db, (tx) =>
      tx.execute(sql`select app.learner_record_slide(${deliveryId}, ${slideIndex}, ${durationSec})`),
    );
    return { ok: true };
  } catch (e) {
    return { ok: false, error: learnerError(e, "閲覧の記録に失敗しました") };
  }
}

/** 問題ごとの採点結果。正解・全体の解説・選択肢ごとの解説は、合格（または修了済み）のときだけ入る */
export interface QuizFeedback {
  correct: boolean;
  /** 選んだ選択肢の解説 */
  chosen_explanation: string | null;
  answer_index?: number;
  explanation?: string | null;
  option_explanations?: string[] | null;
}

export type QuizResult =
  | { ok: true; correct: number; total: number; passed: boolean; passRate: number; feedback: QuizFeedback[]; completedAt: string | null }
  | { ok: false; error: string };

/**
 * テストの採点（DB の正解で採点し、正答率が会社の合格基準以上なら修了）。
 * answers は「元の問題の順番」に並べた「元の選択肢の番号」（画面での並べ替えは戻してから送る）
 */
export async function submitQuiz(ctx: LearnerContext, deliveryId: string, answers: number[]): Promise<QuizResult> {
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ correct_count: number; question_count: number; passed: boolean; pass_rate: number; feedback: QuizFeedback[]; completed_at: Date | null }>(
        sql`select * from app.learner_submit_quiz(${deliveryId}, array[${sql.join(
          answers.map((a) => sql`${a}`),
          sql`, `,
        )}]::int[])`,
      ),
    );
    const r = rows[0];
    return {
      ok: true,
      correct: Number(r.correct_count),
      total: Number(r.question_count),
      passed: r.passed,
      passRate: Number(r.pass_rate),
      feedback: r.feedback,
      completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    };
  } catch (e) {
    return { ok: false, error: learnerError(e, "採点に失敗しました。もう一度送信してください") };
  }
}

export type LearnerVideoEvent =
  | { type: "video_open"; position: number }
  | { type: "video_seek_blocked"; position: number; requested: number }
  | { type: "video_play"; position: number }
  | { type: "video_pause"; position: number; watched_seconds: number; played_seconds?: number }
  | {
      type: "video_progress";
      reason: "interval" | "chapter" | "ended" | "leave";
      position: number;
      ranges: [number, number][];
      watched_seconds: number;
      chapter?: number;
      /** 前回の記録から実際に再生した秒数（画面が測る。サーバーが経過時間で上限をかける） */
      played_seconds?: number;
    };

export type VideoRecordResult =
  | { ok: true; completed: boolean; accepted: boolean; chaptersDone: number[] }
  | { ok: false; error: string };

/**
 * 動画の視聴の記録（V07）。最後まで見たかは DB の関数がサーバー側で判定する
 * （ブラウザから届いた completed は使わない。範囲の増え方が経過時間を超えていれば受け付けない）
 */
export async function recordVideo(ctx: LearnerContext, deliveryId: string, e: LearnerVideoEvent): Promise<VideoRecordResult> {
  const ranges = e.type === "video_progress" ? JSON.stringify(e.ranges) : null;
  const watched = e.type === "video_pause" || e.type === "video_progress" ? e.watched_seconds : 0;
  const reason = e.type === "video_progress" ? e.reason : null;
  const chapter = e.type === "video_progress" && Number.isInteger(e.chapter) ? e.chapter! : null;
  const played = (e.type === "video_pause" || e.type === "video_progress") && e.played_seconds !== undefined ? e.played_seconds : null;
  const requested = e.type === "video_seek_blocked" ? e.requested : null;
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ completed: boolean; accepted: boolean; chapters_done: number[] }>(
        sql`select * from app.learner_record_video(${deliveryId}, ${e.type}, ${e.position}, ${ranges}::jsonb, ${watched}, ${reason}, ${chapter}, ${played}::numeric, ${requested}::numeric)`,
      ),
    );
    const r = rows[0];
    return { ok: true, completed: r.completed, accepted: r.accepted, chaptersDone: (r.chapters_done ?? []).map(Number) };
  } catch (err) {
    return { ok: false, error: learnerError(err, "視聴の記録に失敗しました") };
  }
}
