/**
 * メールの文面。件名・本文（テキスト）・本文（HTML）をまとめて返す。
 * HTML は装飾を最小限にし、どのメールソフトでも読めるようにする。
 */
import type { MailMessage } from "./send";
import { MAIL_SUBJECT_PREFIX, SERVICE_NAME } from "@/lib/brand";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function layout(paragraphs: string[], action?: { label: string; url: string }): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;line-height:1.7">${esc(p)}</p>`).join("");
  const button = action
    ? `<p style="margin:24px 0"><a href="${esc(action.url)}" style="display:inline-block;background:#1f4371;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px">${esc(action.label)}</a></p>
       <p style="margin:0 0 16px;font-size:12px;color:#666;word-break:break-all">ボタンが押せない場合は、次のURLをブラウザに貼り付けてください。<br>${esc(action.url)}</p>`
    : "";
  return `<!doctype html><html lang="ja"><body style="margin:0;padding:24px;font-family:sans-serif;color:#1a1a1a;font-size:14px">
<div style="max-width:560px;margin:0 auto">${body}${button}
<hr style="border:none;border-top:1px solid #ddd;margin:24px 0">
<p style="font-size:12px;color:#666;margin:0">このメールは送信専用アドレスから送っています。返信はできません。</p></div></body></html>`;
}

const footer = "\n\n--\nこのメールは送信専用アドレスから送っています。返信はできません。";

export function passwordResetMail(to: string, url: string, expiresMinutes = 60): MailMessage {
  const lines = [
    "パスワード再設定のご依頼を受け付けました。",
    `次のリンクから新しいパスワードを設定してください（有効期限：${expiresMinutes}分）。`,
    "お心当たりがない場合は、このメールを破棄してください。パスワードは変わりません。",
  ];
  return {
    to,
    subject: `${MAIL_SUBJECT_PREFIX}パスワード再設定のご案内`,
    text: `${lines.join("\n")}\n\n${url}${footer}`,
    html: layout(lines, { label: "パスワードを再設定する", url }),
  };
}

export function invitationMail(to: string, opts: { tenantName: string; inviterLabel: string; url: string; expiresHours: number }): MailMessage {
  const lines = [
    `${opts.inviterLabel} から、${opts.tenantName} の管理者として招待されました。`,
    `次のリンクからパスワードを設定すると、管理画面を使えるようになります（有効期限：${opts.expiresHours}時間）。`,
    "お心当たりがない場合は、このメールを破棄してください。",
  ];
  return {
    to,
    subject: `${MAIL_SUBJECT_PREFIX}${opts.tenantName} の管理者アカウントのご案内`,
    text: `${lines.join("\n")}\n\n${opts.url}${footer}`,
    html: layout(lines, { label: "パスワードを設定する", url: opts.url }),
  };
}

export function testMail(to: string, sentAt: string): MailMessage {
  const lines = [
    `${SERVICE_NAME}からのテストメールです。`,
    `送信日時：${sentAt}`,
    "このメールが届いていれば、送信元アドレス・表示名・送信の設定は正しく動いています。",
  ];
  return {
    to,
    subject: `${MAIL_SUBJECT_PREFIX}送信テスト`,
    text: `${lines.join("\n")}${footer}`,
    html: layout(lines),
  };
}

/** 受講者のログインリンク（本人の再発行依頼。配信の案内は T07 で別の文面にする） */
export function learnerLinkMail(
  to: string,
  opts: { memberName: string; tenantName: string; url: string; expiresAt: string },
): MailMessage {
  const lines = [
    `${opts.memberName} 様`,
    `${opts.tenantName} の情報セキュリティ教育の受講リンクをお送りします。`,
    `次のリンクを開き、「受講を始める」を押してください（有効期限：${opts.expiresAt}）。一度使うと、同じ端末では30日間ログインしたままになります。`,
    "お心当たりがない場合は、このメールを破棄してください。",
  ];
  return {
    to,
    subject: `${MAIL_SUBJECT_PREFIX}${opts.tenantName} 受講リンクのご案内`,
    text: `${lines.join("\n")}\n\n${opts.url}${footer}`,
    html: layout(lines, { label: "受講画面を開く", url: opts.url }),
  };
}

/** 配信の案内（受講者ごとの受講リンク付き） */
export function deliveryMail(
  to: string,
  opts: { memberName: string; tenantName: string; title: string; dueOn: string; url: string },
): MailMessage {
  const lines = [
    `${opts.memberName} 様`,
    `${opts.tenantName} から、情報セキュリティ教育「${opts.title}」の受講のお願いです。`,
    `受講期限：${opts.dueOn}`,
    "次のリンクを開き、「受講を始める」を押してください。このリンクはあなた専用です。ほかの人に転送しないでください。",
  ];
  return {
    to,
    subject: `【受講のお願い】${opts.title}（期限 ${opts.dueOn}）`,
    text: `${lines.join("\n")}\n\n${opts.url}${footer}`,
    html: layout(lines, { label: "受講を始める", url: opts.url }),
  };
}

/** リマインド（自動・手動とも同じ文面。リンクは毎回新しく発行する） */
export function reminderMail(
  to: string,
  opts: { memberName: string; tenantName: string; title: string; dueOn: string; daysLeft: number; url: string },
): MailMessage {
  const when = opts.daysLeft > 0 ? `あと${opts.daysLeft}日` : opts.daysLeft === 0 ? "本日" : `${-opts.daysLeft}日前`;
  const lines = [
    `${opts.memberName} 様`,
    `${opts.tenantName} の情報セキュリティ教育「${opts.title}」が、まだ修了していません。`,
    `受講期限：${opts.dueOn}（${when}）`,
    "次のリンクから受講を続けてください。以前のメールのリンクを使った場合も、このリンクから開けます。",
  ];
  return {
    to,
    subject: `【リマインド】${opts.title}（期限 ${opts.dueOn}）`,
    text: `${lines.join("\n")}\n\n${opts.url}${footer}`,
    html: layout(lines, { label: "受講画面を開く", url: opts.url }),
  };
}

/** 動画の書き出しが終わった知らせ（依頼した管理者へ。完了・失敗の両方） */
export function renderDoneMail(
  to: string,
  opts: { name: string | null; title: string; versionNo: number; succeeded: boolean; error: string | null; url: string },
): MailMessage {
  const lines = [
    `${opts.name ? `${opts.name} 様` : "ご担当者様"}`,
    opts.succeeded
      ? `ご依頼の教材「${opts.title}」第${opts.versionNo}版の動画の書き出しが終わりました。教材ライブラリの「動画」から確認し、配信で受講形式を「動画」にすると受講者が動画で受講できます。`
      : `ご依頼の教材「${opts.title}」第${opts.versionNo}版の動画の書き出しが、うまくいきませんでした。お手数ですが、教材ライブラリの「動画」からもう一度依頼してください。`,
    ...(!opts.succeeded && opts.error ? [`内容：${opts.error}`] : []),
  ];
  return {
    to,
    subject: opts.succeeded ? `【動画の書き出し完了】${opts.title}` : `【動画の書き出しの失敗】${opts.title}`,
    text: `${lines.join("\n")}\n\n${opts.url}${footer}`,
    html: layout(lines, { label: "教材ライブラリを開く", url: opts.url }),
  };
}
