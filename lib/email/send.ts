/**
 * メール送信（Resend の HTTP API）。
 *
 * - RESEND_API_KEY … 送信専用キー（smartflow-design.com 限定）。未設定ならログに出すだけ（開発用）
 * - MAIL_FROM_ADDRESS … 送信元アドレス（既定：no-reply@smartflow-design.com）
 * - MAIL_FROM_NAME    … 送信元の表示名（既定：ISMS教育ツール）
 *
 * サーバー側（認証・招待・リマインド・スクリプト）からだけ呼ぶ。
 */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface MailResult {
  /** Resend のメールID。送らなかった（開発用のログ出力）ときは null */
  id: string | null;
}

export function mailFrom(env: NodeJS.ProcessEnv = process.env): string {
  const address = env.MAIL_FROM_ADDRESS || "no-reply@smartflow-design.com";
  const name = env.MAIL_FROM_NAME || "ISMS教育ツール";
  return `${name} <${address}>`;
}

/** ログ用：宛先の一部を伏せる（例：ab***@example.com） */
export function maskAddress(address: string): string {
  const [local, domain] = address.split("@");
  return `${local.slice(0, 2)}***@${domain ?? ""}`;
}

export async function sendMail(msg: MailMessage, env: NodeJS.ProcessEnv = process.env): Promise<MailResult> {
  const key = env.RESEND_API_KEY;
  if (!key) {
    console.info(`[mail] RESEND_API_KEY 未設定のため送信せずログに出力：to=${maskAddress(msg.to)} subject=${msg.subject}\n${msg.text}`);
    return { id: null };
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: mailFrom(env), to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
  if (!res.ok || !body.id) {
    throw new Error(`メール送信に失敗しました（${res.status} ${body.name ?? ""}：${body.message ?? "不明なエラー"}）`);
  }
  return { id: body.id };
}

/** 1日に送ってよい通数（Resend の無料プランは100通）。MAIL_DAILY_LIMIT で変えられる */
export function mailDailyLimit(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseInt(env.MAIL_DAILY_LIMIT ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : 100;
}

export type BatchResult = { ok: true; id: string | null } | { ok: false; error: string };

/**
 * まとめて送る（Resend の一括送信。1回100通まで、100通を超える分は分けて送る）。
 * 結果は msgs と同じ順番で返す。一括送信は1通でも不正があると、その回の全体が失敗する。
 */
export async function sendMailBatch(msgs: MailMessage[], env: NodeJS.ProcessEnv = process.env): Promise<BatchResult[]> {
  const key = env.RESEND_API_KEY;
  if (!key) {
    for (const m of msgs) {
      console.info(`[mail] RESEND_API_KEY 未設定のため送信せずログに出力：to=${maskAddress(m.to)} subject=${m.subject}\n${m.text}`);
    }
    return msgs.map(() => ({ ok: true, id: null }));
  }
  const results: BatchResult[] = [];
  for (let i = 0; i < msgs.length; i += 100) {
    const chunk = msgs.slice(i, i + 100);
    try {
      const res = await fetch("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(
          chunk.map((m) => ({ from: mailFrom(env), to: [m.to], subject: m.subject, text: m.text, html: m.html })),
        ),
      });
      const body = (await res.json().catch(() => ({}))) as { data?: { id: string }[]; message?: string; name?: string };
      if (!res.ok || !Array.isArray(body.data) || body.data.length !== chunk.length) {
        const error = `送信に失敗しました（${res.status} ${body.name ?? ""}：${body.message ?? "不明なエラー"}）`;
        results.push(...chunk.map(() => ({ ok: false as const, error })));
      } else {
        results.push(...body.data.map((d) => ({ ok: true as const, id: d.id })));
      }
    } catch (e) {
      const error = `送信に失敗しました（${e instanceof Error ? e.message : "通信エラー"}）`;
      results.push(...chunk.map(() => ({ ok: false as const, error })));
    }
  }
  return results;
}
