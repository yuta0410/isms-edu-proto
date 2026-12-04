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
