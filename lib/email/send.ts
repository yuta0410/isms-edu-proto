/**
 * メール送信（Resend の HTTP API）。
 *
 * - RESEND_API_KEY … 送信専用キー（送信元のドメインに限定したもの）。未設定ならログに出すだけ（開発用）
 * - MAIL_FROM_ADDRESS … 送信元アドレス（既定：no-reply@e-and-n.co.jp。運営者 株式会社イーアンドエヌ のドメイン）
 * - MAIL_FROM_NAME    … 送信元の表示名（既定：サービス名 lib/brand.json）
 *
 * サーバー側（認証・招待・リマインド・スクリプト）からだけ呼ぶ。
 * - 操作マニュアル動画の録画（manual/）のときだけ：送らずに、送るはずの中身を MANUAL_MAIL_LOG のファイルに残す。
 *   録画用のビルド（NEXT_PUBLIC_MANUAL_RECORDING=1。ビルドのときに値が埋め込まれる）だけで動き、本番のビルドでは消える
 */
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { SERVICE_NAME } from "@/lib/brand";

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** 差出人の表示名（標的型メール訓練だけ。「〜（訓練）」。送信元のアドレスは変えない） */
  fromName?: string;
}

export interface MailResult {
  /** Resend のメールID。送らなかった（開発用のログ出力）ときは null */
  id: string | null;
}

export function mailFrom(env: NodeJS.ProcessEnv = process.env, fromName?: string): string {
  const address = env.MAIL_FROM_ADDRESS || "no-reply@e-and-n.co.jp";
  // 表示名に使えない文字（" < > @ 改行）は取り除く
  const custom = fromName?.replace(/["<>@\r\n]/g, "").trim();
  const name = custom || env.MAIL_FROM_NAME || SERVICE_NAME;
  return `${name} <${address}>`;
}

/** ログ用：宛先の一部を伏せる（例：ab***@example.com） */
export function maskAddress(address: string): string {
  const [local, domain] = address.split("@");
  return `${local.slice(0, 2)}***@${domain ?? ""}`;
}

/**
 * 送らない宛先：架空のアドレス用に予約されたドメイン（RFC 2606・6761）。
 * デモ用パートナーのシード（〜.example）や確認用アカウント（example.com）に誤って送らないための安全装置（T22）。
 */
const RESERVED_DOMAIN = /(^|\.)(example|test|invalid|localhost)$|(^|\.)example\.(com|net|org)$/i;
export function isReservedAddress(address: string): boolean {
  const domain = address.split("@")[1]?.trim().toLowerCase() ?? "";
  return !domain || RESERVED_DOMAIN.test(domain);
}
export const RESERVED_ADDRESS_ERROR = "架空のアドレス用のドメインのため送信しません";

/** 録画用：送らずにファイルへ（架空のアドレスも送ったことにする）。録画用のビルドでなければ null */
function captureForManual(msgs: MailMessage[]): string[] | null {
  if (process.env.NEXT_PUBLIC_MANUAL_RECORDING !== "1") return null;
  const file = process.env.MANUAL_MAIL_LOG;
  if (!file) return null;
  return msgs.map((m) => {
    const id = `manual-${randomUUID()}`;
    appendFileSync(file, JSON.stringify({ id, at: new Date().toISOString(), to: m.to, subject: m.subject, text: m.text }) + "\n");
    return id;
  });
}

export async function sendMail(msg: MailMessage, env: NodeJS.ProcessEnv = process.env): Promise<MailResult> {
  const captured = captureForManual([msg]);
  if (captured) return { id: captured[0] };
  if (isReservedAddress(msg.to)) {
    console.info(`[mail] ${RESERVED_ADDRESS_ERROR}：to=${maskAddress(msg.to)} subject=${msg.subject}`);
    return { id: null };
  }
  const key = env.RESEND_API_KEY;
  if (!key) {
    console.info(`[mail] RESEND_API_KEY 未設定のため送信せずログに出力：to=${maskAddress(msg.to)} subject=${msg.subject}\n${msg.text}`);
    return { id: null };
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: mailFrom(env, msg.fromName), to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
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
  const captured = captureForManual(msgs);
  if (captured) return captured.map((id) => ({ ok: true as const, id }));
  // 架空のアドレス用のドメインは送らず「失敗」として返す（送信履歴に理由が残る）。残りだけを送り、元の順番に戻す
  const sendable = msgs.flatMap((m, i) => (isReservedAddress(m.to) ? [] : [i]));
  if (sendable.length < msgs.length) {
    const sent = await sendDeliverable(sendable.map((i) => msgs[i]), env);
    const out: BatchResult[] = msgs.map(() => ({ ok: false, error: RESERVED_ADDRESS_ERROR }));
    sendable.forEach((i, k) => (out[i] = sent[k]));
    return out;
  }
  return sendDeliverable(msgs, env);
}

async function sendDeliverable(msgs: MailMessage[], env: NodeJS.ProcessEnv): Promise<BatchResult[]> {
  if (msgs.length === 0) return [];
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
          chunk.map((m) => ({ from: mailFrom(env, m.fromName), to: [m.to], subject: m.subject, text: m.text, html: m.html })),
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
