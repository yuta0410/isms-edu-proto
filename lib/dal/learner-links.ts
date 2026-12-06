/**
 * 受講者のログインリンクの発行。鍵はここで作り、DB にはハッシュ値だけを渡す。
 * 有効期限は DB 側で決まる（配信の受講期限の日の終わり。配信なし・期限切れの配信は14日）。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { appBaseUrl } from "@/lib/app-url";
import { withDbContext } from "@/lib/db";
import { mailDailyLimit, maskAddress, sendMail } from "@/lib/email/send";
import { learnerLinkMail } from "@/lib/email/templates";
import { newToken } from "@/lib/learner/tokens";

import type { DalContext } from "./context";
import { formatJst } from "@/lib/format-jst";

export function learnerLinkUrl(raw: string): string {
  return `${appBaseUrl()}/learn/l/${raw}`;
}

/** 会社の管理者が受講者1人にリンクを発行する（画面に表示・メールで送るのは呼び出し側） */
export async function issueLearnerLink(
  ctx: DalContext,
  memberId: string,
  deliveryId: string | null = null,
): Promise<{ ok: true; url: string; expiresAt: string } | { ok: false; error: string }> {
  if (ctx.isOem || !ctx.db.tenantId) return { ok: false, error: "受講リンクは各社の管理者が発行します" };
  const token = newToken();
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ expires_at: Date }>(
        sql`select app.issue_learner_link(${memberId}, ${deliveryId}, ${token.hash}) as expires_at`,
      ),
    );
    return { ok: true, url: learnerLinkUrl(token.raw), expiresAt: formatJst(new Date(rows[0].expires_at))! };
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code;
    if (code === "42501") return { ok: false, error: "この受講者のリンクは発行できません（権限がないか、無効にした受講者です）" };
    console.error("[learner-links] 発行に失敗", code ?? (e instanceof Error ? e.name : "unknown"));
    return { ok: false, error: "発行できませんでした。時間をおいてもう一度お試しください" };
  }
}

/**
 * 受講者本人がメールアドレスで新しいリンクを依頼する（ログイン前）。
 * 登録の有無にかかわらず呼び出し側は同じ表示にする（誰が登録されているかを推測させない）。
 */
export async function requestLearnerLinksByEmail(email: string): Promise<void> {
  const tokens = [newToken(), newToken(), newToken()];
  const { rows } = await withDbContext({}, (tx) =>
    tx.execute<{ token_hash: string; member_name: string; tenant_name: string; expires_at: Date }>(sql`
      select * from app.issue_learner_links_by_email(
        ${email}, array[${sql.join(tokens.map((t) => sql`${t.hash}`), sql`, `)}]::text[], ${mailDailyLimit()})`),
  );
  for (const r of rows) {
    const raw = tokens.find((t) => t.hash === r.token_hash)!.raw;
    try {
      await sendMail(
        learnerLinkMail(email, {
          memberName: r.member_name,
          tenantName: r.tenant_name,
          url: learnerLinkUrl(raw),
          expiresAt: formatJst(new Date(r.expires_at))!,
        }),
      );
    } catch (e) {
      console.error(`[learner-links] 送信失敗 ${maskAddress(email)}`, e instanceof Error ? e.message : e);
    }
  }
}
