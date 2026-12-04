"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq, sql } from "drizzle-orm";

import { getAuthDb, withDbContext } from "@/lib/db";
import { memberships, users } from "@/lib/db/schema";
import { requestLearnerLinksByEmail } from "@/lib/dal/learner-links";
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
