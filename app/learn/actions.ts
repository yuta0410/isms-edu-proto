"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";

import { getAuthDb, withDbContext } from "@/lib/db";
import { memberships, users } from "@/lib/db/schema";
import { recordSlideView, submitQuiz, type QuizResult } from "@/lib/dal/learner";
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
