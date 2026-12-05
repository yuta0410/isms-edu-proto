"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";

import { getAuthDb, withDbContext } from "@/lib/db";
import { memberships, users } from "@/lib/db/schema";
import {
  recordSlideView,
  recordVideo,
  refreshMyVideoUrl,
  submitQuiz,
  type LearnerVideoEvent,
  type QuizResult,
  type VideoRecordResult,
} from "@/lib/dal/learner";
import { requestLearnerLinksByEmail } from "@/lib/dal/learner-links";
import { getLearnerContext } from "@/lib/learner/session";
import { DEMO_ACCOUNTS, isDemoMode } from "@/lib/demo/accounts";
import { redeemLinkAndSetCookie } from "@/lib/learner/redeem";
import { hashToken, isTokenShape, LEARNER_COOKIE, newToken } from "@/lib/learner/tokens";

function afterLogin(deliveryId: string): never {
  redirect(deliveryId ? `/learn/courses/${deliveryId}` : "/learn");
}

/** 「受講を始める」（POST）。ここで初めてリンクを使用済みにする */
export async function redeemLinkAction(formData: FormData): Promise<void> {
  const token = formData.get("token");
  if (!isTokenShape(token)) redirect("/learn/login");
  const deliveryId = await redeemLinkAndSetCookie(token);
  if (deliveryId === null) redirect(`/learn/l/${token}`); // 使用済み・期限切れの表示に戻す
  afterLogin(deliveryId);
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export type RequestLinkState = { status: "idle" } | { status: "sent" } | { status: "error"; message: string };

/** メールアドレスで新しいリンクを依頼する。登録の有無にかかわらず同じ表示を返す */
export async function requestLinkAction(_prev: RequestLinkState, formData: FormData): Promise<RequestLinkState> {
  const email = String(formData.get("email") ?? "").trim();
  if (!EMAIL.test(email) || email.length > 254) {
    return { status: "error", message: "メールアドレスの形式が正しくありません" };
  }
  try {
    await requestLearnerLinksByEmail(email);
  } catch (e) {
    // 失敗した問い合わせの文（メールアドレスを含む）はログに出さない
    const code = (e as { cause?: { code?: string } })?.cause?.code;
    console.error("[learn] 受講リンクの再発行に失敗", code ?? (e instanceof Error ? e.name : "unknown"));
    return { status: "error", message: "受け付けられませんでした。時間をおいてもう一度お試しください" };
  }
  return { status: "sent" };
}

export async function learnerLogoutAction(): Promise<void> {
  const store = await cookies();
  const raw = store.get(LEARNER_COOKIE)?.value;
  if (isTokenShape(raw)) {
    await withDbContext({}, (tx) => tx.execute(sql`select app.revoke_learner_session(${hashToken(raw)})`));
  }
  store.delete(LEARNER_COOKIE);
  redirect("/learn/login");
}

/**
 * デモ用：スマートフローの受講者の1人として入る（NEXT_PUBLIC_DEMO_MODE のときだけ）。
 * デモ用の会社の管理者として通常どおりリンクを発行し、そのまま使う。
 */
export async function demoLearnerAction(): Promise<void> {
  if (!isDemoMode()) redirect("/learn/login");
  const account = DEMO_ACCOUNTS.find((a) => a.key === "smart-flow")!;
  const [user] = await getAuthDb().select({ id: users.id }).from(users).where(eq(users.email, account.email));
  if (!user) redirect("/learn/login?demo=missing");
  const [m] = await withDbContext({ userId: user.id }, (tx) =>
    tx
      .select({ tenantId: memberships.tenantId })
      .from(memberships)
      .where(and(eq(memberships.userId, user.id), eq(memberships.status, "active"))),
  );
  if (!m?.tenantId) redirect("/learn/login?demo=missing");
  const link = newToken();
  await withDbContext({ userId: user.id, tenantId: m.tenantId }, async (tx) => {
    // 未完了の受講がいちばん多い受講者（デモで受講の流れを見せるため）
    const { rows } = await tx.execute<{ id: string }>(sql`
      select e.member_id as id from public.enrollments e join public.members mm on mm.id = e.member_id
       where mm.status <> 'inactive'
       group by e.member_id, mm.name
       order by count(*) filter (where e.status <> 'completed') desc, mm.name limit 1`);
    if (!rows[0]) throw new Error("demo learner not found");
    await tx.execute(sql`select app.issue_learner_link(${rows[0].id}, null, ${link.hash})`);
  });
  const deliveryId = await redeemLinkAndSetCookie(link.raw);
  if (deliveryId === null) redirect("/learn/login?demo=missing");
  redirect("/learn");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGN_IN_AGAIN = "ログインの期限が切れました。メールのリンクから開き直してください";

/** スライドを見た記録（受講画面がスライドを移るたびに呼ぶ） */
export async function recordSlideAction(deliveryId: string, slideIndex: number, durationSec: number) {
  if (!UUID.test(String(deliveryId)) || !Number.isInteger(slideIndex) || !Number.isFinite(durationSec)) {
    return { ok: false as const, error: "記録の内容が正しくありません" };
  }
  const ctx = await getLearnerContext();
  if (!ctx) return { ok: false as const, error: SIGN_IN_AGAIN };
  return recordSlideView(ctx, deliveryId, slideIndex, Math.round(durationSec));
}

/** テストの回答を送る（採点はサーバーと DB で行う） */
export async function submitQuizAction(deliveryId: string, answers: number[]): Promise<QuizResult> {
  if (!UUID.test(String(deliveryId)) || !Array.isArray(answers) || answers.length > 100 || !answers.every((a) => Number.isInteger(a) && a >= 0 && a < 10)) {
    return { ok: false, error: "回答の内容が正しくありません" };
  }
  const ctx = await getLearnerContext();
  if (!ctx) return { ok: false, error: SIGN_IN_AGAIN };
  const r = await submitQuiz(ctx, deliveryId, answers);
  if (r.ok && r.passed) {
    for (const p of ["/learn", "/admin/dashboard", "/admin/distribution"]) revalidatePath(p);
  }
  return r;
}

const num = (v: unknown, max: number) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;
const REASONS = ["interval", "chapter", "ended", "leave"] as const;

/** 届いた視聴のイベントを、記録してよい形に整える（形が崩れていれば null。範囲の中身は DB の関数でも確かめる） */
function cleanVideoEvent(raw: unknown): LearnerVideoEvent | null {
  const e = (raw ?? {}) as Record<string, unknown>;
  if (!num(e.position, 7200)) return null;
  const position = Number(e.position);
  // 実際に再生した秒数（任意。サーバーが経過時間で上限をかける）
  const played = e.played_seconds === undefined ? {} : num(e.played_seconds, 86400) ? { played_seconds: Number(e.played_seconds) } : null;
  if (played === null) return null;
  if (e.type === "video_open") return { type: "video_open", position };
  if (e.type === "video_seek_blocked") return num(e.requested, 7200) ? { type: "video_seek_blocked", position, requested: Number(e.requested) } : null;
  if (e.type === "video_play") return { type: "video_play", position };
  if (e.type === "video_pause") return num(e.watched_seconds, 86400) ? { type: "video_pause", position, watched_seconds: Number(e.watched_seconds), ...played } : null;
  if (e.type !== "video_progress" || !REASONS.includes(e.reason as (typeof REASONS)[number]) || !num(e.watched_seconds, 86400)) return null;
  if (!Array.isArray(e.ranges) || e.ranges.length > 200) return null;
  const ranges: [number, number][] = [];
  for (const r of e.ranges) {
    if (!Array.isArray(r) || r.length !== 2 || !num(r[0], 7200) || !num(r[1], 7200)) return null;
    ranges.push([r[0], r[1]]);
  }
  return {
    type: "video_progress",
    reason: e.reason as (typeof REASONS)[number],
    position,
    ranges,
    watched_seconds: Number(e.watched_seconds),
    ...played,
    ...(Number.isInteger(e.chapter) && Number(e.chapter) >= 0 && Number(e.chapter) < 100 ? { chapter: Number(e.chapter) } : {}),
  };
}

/** 動画の再生用 URL を取り直す（期限の前に。再生位置は画面が保つ） */
export async function refreshVideoUrlAction(deliveryId: string): Promise<{ ok: true; id: string; url: string } | { ok: false; error: string }> {
  if (!UUID.test(String(deliveryId))) return { ok: false, error: "配信が正しくありません" };
  const ctx = await getLearnerContext();
  if (!ctx) return { ok: false, error: SIGN_IN_AGAIN };
  const r = await refreshMyVideoUrl(ctx, deliveryId);
  return r ? { ok: true, ...r } : { ok: false, error: "動画を読み込めませんでした。開き直してください" };
}

/** 動画の視聴の記録（開いた・再生・停止・30秒ごと・チャプターを見終えたとき・最後まで再生したとき・画面を離れるとき・早送りしようとしたとき） */
export async function recordVideoAction(deliveryId: string, event: unknown): Promise<VideoRecordResult> {
  const e = cleanVideoEvent(event);
  if (!UUID.test(String(deliveryId)) || !e) return { ok: false, error: "記録の内容が正しくありません" };
  const ctx = await getLearnerContext();
  if (!ctx) return { ok: false, error: SIGN_IN_AGAIN };
  return recordVideo(ctx, deliveryId, e);
}
