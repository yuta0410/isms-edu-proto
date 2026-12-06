/**
 * 標的型攻撃メール訓練の文面の決まり（DB・サーバーの機能を使わない。画面・サーバー・自動テストで共通）。
 *
 * - 実在の企業・サービス・ブランド・公的機関の名前、URL・ドメイン・メールアドレス・電話番号は使えない（checkContent）
 * - 本文には訓練用リンクの差し込み位置 {{訓練リンク}} を1つだけ入れる
 * - 返信や本文への記入で、パスワード・カード番号・口座番号などを求める文は使えない（だまし取る文面にしない）
 * - 報告の案内（報告用リンク・受付方法）は、送るときに本文の末尾へ必ず付ける（buildTrainingMail）
 * - 差出人の表示名は管理者が書いた一般的な呼び方をそのまま使う。送信元のアドレスは no-reply@e-and-n.co.jp のまま
 * - 送る前に、訓練を実施することがあると社員に周知したかを確かめる（NOTICE_CONFIRM）
 */

export const LINK_PLACEHOLDER = "{{訓練リンク}}";

export const DIFFICULTIES = [
  { value: "easy", label: "やさしい", prompt: "不自然な日本語・急かす言葉・差出人の不一致など、気づく手がかりを3つ以上はっきり入れる" },
  { value: "normal", label: "ふつう", prompt: "よくある業務の連絡に近い文面にし、気づく手がかりを2つ程度入れる" },
  { value: "hard", label: "難しい", prompt: "自然な業務の連絡に近い文面にし、気づく手がかりは1〜2つの小さな違和感（急ぎの依頼・いつもと違う手順など）にする" },
] as const;
export type Difficulty = (typeof DIFFICULTIES)[number]["value"];

export const SENDER_KINDS = [
  { value: "internal", label: "社内（総務・情報システムなど）", example: "情報システム担当" },
  { value: "partner", label: "取引先", example: "取引先 経理担当" },
  { value: "public", label: "公共サービス（実在の名前は使わない）", example: "配送サービス お客様窓口" },
] as const;
export type SenderKind = (typeof SENDER_KINDS)[number]["value"];

export const THEME_EXAMPLES = ["配送の不在通知", "社内システムの再ログイン", "経費精算の督促", "請求書の確認依頼", "共有ファイルの閲覧依頼"];

export const LIMITS = { title: 80, theme: 80, senderName: 30, subject: 120, body: 4000, hint: 120, hints: 6, reportGuide: 600 } as const;

export const difficultyLabel = (v: string) => DIFFICULTIES.find((d) => d.value === v)?.label ?? v;
export const senderKindLabel = (v: string) => SENDER_KINDS.find((d) => d.value === v)?.label ?? v;

/**
 * 使えない名前（実在の企業・サービス・ブランド・公的機関。なりすましに使われやすいもの）。
 * 一覧にない実在の名前も、AI への指示と管理者の確認で防ぐ。足すときは小文字・カタカナ・漢字の表記をそろえる
 */
export const BLOCKED_NAMES = [
  // 通販・決済・金融
  "amazon", "アマゾン", "楽天", "rakuten", "paypay", "ペイペイ", "paypal", "ペイパル", "メルカリ", "mercari",
  "三井住友", "三菱ufj", "三菱東京", "みずほ", "ゆうちょ", "りそな", "イオン", "セゾン", "jcb", "visa", "mastercard",
  "マスターカード", "アメリカン・エキスプレス", "american express", "amex", "エポス", "ライフカード", "auじぶん", "住信sbi",
  "sbi証券", "楽天証券", "野村證券",
  // 配送
  "ヤマト運輸", "クロネコ", "佐川", "日本郵便", "郵便局", "ゆうパック", "西濃運輸", "福山通運", "dhl", "fedex", "ups",
  // IT・通信・SNS
  "microsoft", "マイクロソフト", "office 365", "office365", "microsoft 365", "outlook", "teams", "onedrive", "sharepoint",
  "google", "グーグル", "gmail", "apple", "アップル", "icloud", "itunes", "line", "yahoo", "ヤフー",
  "facebook", "フェイスブック", "instagram", "インスタグラム", "twitter", "ツイッター", "meta", "netflix", "ネットフリックス",
  "dropbox", "slack", "zoom", "salesforce", "docusign", "adobe", "アドビ", "chatwork", "チャットワーク", "サイボウズ", "kintone",
  "box", "freee", "マネーフォワード", "ntt", "ドコモ", "docomo", "kddi", "ソフトバンク", "softbank", "楽天モバイル",
  // 公的機関・公的な仕組み
  "国税庁", "税務署", "e-tax", "日本年金機構", "年金機構", "警察庁", "警視庁", "総務省", "厚生労働省", "経済産業省",
  "マイナポータル", "マイナンバー", "国民生活センター", "消費者庁", "ハローワーク",
  // 運営者・このサービス
  "イーアンドエヌ", "e-and-n", "smartflow", "スマートフロー",
] as const;

/** 2文字以下の英字の名前（ups・box・ntt など）は単語として現れたときだけ。日本語は含まれていれば使えない */
export function findBlockedNames(text: string): string[] {
  const lower = text.toLowerCase().normalize("NFKC");
  return BLOCKED_NAMES.filter((n) => {
    const name = n.toLowerCase();
    if (/^[a-z0-9 .\-]+$/.test(name)) {
      const re = new RegExp(`(^|[^a-z0-9])${name.replace(/[.\-]/g, "\\$&")}([^a-z0-9]|$)`);
      return re.test(lower);
    }
    return lower.includes(name);
  });
}

/** だまし取る文面（返信・記入で個人の情報や金銭を求める）に使われる言葉 */
const SOLICIT_WORDS = ["暗証番号", "カード番号", "口座番号", "振込先", "振り込み先", "セキュリティコード", "有効期限とカード", "ワンタイムパスワードを"];

const URL_LIKE = /(https?:\/\/|www\.)/i;
const DOMAIN_LIKE = /[a-z0-9-]+\.(com|net|org|jp|co\.jp|ne\.jp|or\.jp|go\.jp|info|biz|io|app|dev|xyz|top|me|us|cn|ru)\b/i;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+/;
const PHONE_LIKE = /0\d{1,4}[-‐－ ]\d{1,4}[-‐－ ]\d{3,4}|\b0120\d{6}\b/;

export interface ContentInput {
  title: string;
  theme: string;
  difficulty: string;
  senderKind: string;
  senderName: string;
  subject: string;
  body: string;
  hints: string[];
  reportGuide: string;
}

/** 文面を確かめる。問題（画面に出す日本語）の一覧を返す。空なら使える */
export function checkContent(c: ContentInput): string[] {
  const problems: string[] = [];
  const len = (s: string) => [...s].length;
  if (!c.title.trim() || len(c.title) > LIMITS.title) problems.push(`訓練の名前は1〜${LIMITS.title}文字にしてください`);
  if (!c.theme.trim() || len(c.theme) > LIMITS.theme) problems.push(`テーマは1〜${LIMITS.theme}文字にしてください`);
  if (!DIFFICULTIES.some((d) => d.value === c.difficulty)) problems.push("難易度を選んでください");
  if (!SENDER_KINDS.some((d) => d.value === c.senderKind)) problems.push("差出人の種類を選んでください");
  if (!c.senderName.trim() || len(c.senderName) > LIMITS.senderName || /[@<>"]/.test(c.senderName))
    problems.push(`差出人の表示名は1〜${LIMITS.senderName}文字で、@ < > " を使わずに書いてください`);
  if (!c.subject.trim() || len(c.subject) > LIMITS.subject) problems.push(`件名は1〜${LIMITS.subject}文字にしてください`);
  if (!c.body.trim() || len(c.body) > LIMITS.body) problems.push(`本文は1〜${LIMITS.body}文字にしてください`);
  const placeholders = c.body.split(LINK_PLACEHOLDER).length - 1;
  if (placeholders !== 1) problems.push(`本文に訓練用リンクの差し込み位置「${LINK_PLACEHOLDER}」を1つだけ入れてください（今は ${placeholders} 個）`);
  if (c.hints.length > LIMITS.hints || c.hints.some((h) => !h.trim() || len(h) > LIMITS.hint))
    problems.push(`見分けるポイントは${LIMITS.hints}個まで、1つ${LIMITS.hint}文字までにしてください`);
  if (len(c.reportGuide) > LIMITS.reportGuide) problems.push(`報告の受付方法の案内は${LIMITS.reportGuide}文字までにしてください`);

  // 実在の名前・URL など（差出人・件名・本文・見分けるポイント・案内のすべて）
  const fields: [string, string][] = [
    ["差出人の表示名", c.senderName],
    ["件名", c.subject],
    ["本文", c.body.split(LINK_PLACEHOLDER).join(" ")],
    ["見分けるポイント", c.hints.join("\n")],
  ];
  for (const [label, text] of fields) {
    const names = findBlockedNames(text);
    if (names.length) problems.push(`${label}に実在の企業・サービス・機関の名前があります（${names.join("、")}）。架空の一般的な名前にしてください`);
    if (URL_LIKE.test(text) || DOMAIN_LIKE.test(text)) problems.push(`${label}に URL やドメインがあります。リンクは「${LINK_PLACEHOLDER}」だけにしてください`);
    if (EMAIL_LIKE.test(text)) problems.push(`${label}にメールアドレスがあります。使えません`);
    if (PHONE_LIKE.test(text)) problems.push(`${label}に電話番号があります。使えません`);
  }
  const solicit = SOLICIT_WORDS.filter((w) => `${c.subject}\n${c.body}`.includes(w));
  if (solicit.length) problems.push(`件名・本文で、個人の情報や金銭を求める言葉は使えません（${solicit.join("、")}）`);
  return problems;
}

/** 差出人の表示名（管理者が書いた呼び方をそのまま使う。送信元のアドレスは変えない） */
export function trainingSenderName(senderName: string): string {
  return senderName.trim();
}

export interface TrainingMail {
  to: string;
  fromName: string;
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 本文の末尾に必ず付ける、報告の案内 */
export function reportFooterLines(reportGuide: string): string[] {
  const guide = reportGuide.trim();
  return [
    "――――――――――",
    "このメールが不審だと思ったら、開かずに報告してください。",
    ...(guide ? [guide] : []),
  ];
}

/**
 * 1人分の訓練メールを組み立てる。本文の {{訓練リンク}} を、その人の訓練用リンクに置き換え、
 * 末尾に報告の案内（報告用リンク）を付ける
 */
export function buildTrainingMail(
  c: { senderName: string; subject: string; body: string; reportGuide: string },
  to: string,
  urls: { link: string; report: string },
): TrainingMail {
  const [before, after] = c.body.split(LINK_PLACEHOLDER);
  const footer = reportFooterLines(c.reportGuide);
  const text = `${before}${urls.link}${after ?? ""}\n\n${footer.join("\n")}\n報告する：${urls.report}`;
  const para = (s: string) =>
    s.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px;line-height:1.7">${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
  const html = `<!doctype html><html lang="ja"><body style="margin:0;padding:24px;font-family:sans-serif;color:#1a1a1a;font-size:14px">
<div style="max-width:560px;margin:0 auto">${para(before)}<p style="margin:0 0 14px"><a href="${esc(urls.link)}">${esc(urls.link)}</a></p>${para((after ?? "").replace(/^\n+/, ""))}
<hr style="border:none;border-top:1px solid #ddd;margin:24px 0">
<p style="font-size:12px;color:#444;margin:0 0 8px;line-height:1.7">${footer.slice(1).map(esc).join("<br>")}</p>
<p style="font-size:12px;margin:0"><a href="${esc(urls.report)}">不審なメールとして報告する</a></p></div></body></html>`;
  return { to, fromName: trainingSenderName(c.senderName), subject: c.subject.trim(), text, html };
}

/** 差出人の種類ごとの、見分けるポイントの既定（手で書いた訓練で、ポイントを書かなかったとき） */
export const DEFAULT_HINTS: Record<SenderKind, string[]> = {
  internal: ["いつもと違う連絡の仕方や、聞いたことのない手順を求めていないか", "急ぎ・期限・アカウント停止などで、考える時間を奪おうとしていないか", "リンク先のアドレスが、いつも使う社内のシステムと同じか"],
  partner: ["担当者の名前・署名・言葉づかいが、いつものやり取りと違わないか", "支払い先の変更や至急の対応など、確認が必要な依頼ではないか", "添付やリンクを開く前に、電話など別の方法で相手に確かめたか"],
  public: ["心当たりのない荷物・手続き・料金の連絡ではないか", "急かす言葉や、不安をあおる言葉がないか", "公式のアプリやブックマークから確かめられないか"],
};

/** 種明かしのページの対処法（どの訓練でも同じ） */
export const RESPONSE_STEPS = [
  "不審なメールのリンクや添付は開かない。開いてしまっても、ID・パスワード・カード番号などは入力しない",
  "差出人・リンク先・依頼の内容に違和感があれば、メールに返信せず、別の方法（電話・社内チャット・公式の窓口）で確かめる",
  "開いてしまった・入力してしまったときは、隠さずにすぐ報告する。早く報告するほど被害を小さくできる",
];

/** 結果の率（％、小数1桁）。分母が0なら null */
export function rate(n: number, d: number): number | null {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}

/** 送信の前に確かめること（チェックしないと送れない。サーバーでも確かめる） */
export const NOTICE_CONFIRM = "社員に、標的型メール訓練を実施することがある旨を事前に周知しましたか";

/** 管理画面に出す注意書き */
export const RESULT_NOTICE =
  "この訓練の結果は、受講者一人ひとりの評価や処分の材料にしないでください。目的は、だますことではなく、不審なメールに気づいて報告する力を育てることです。結果は全体の傾向をつかみ、教材の配信など次の学びにつなげるために使ってください。";
