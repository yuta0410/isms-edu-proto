/**
 * 標的型攻撃メール訓練の文面（件名・本文・見分けるポイント）を Claude API で作る。
 * - 構造化出力（JSON スキーマ）で受け取り、lib/phishing/content.ts の checkContent（実在の名前・URL・だまし取る言葉など）で確かめる。
 *   合わなければ理由を添えて作り直す（最大2回）
 * - 作った文面はそのまま送らない。管理者が画面で確認・編集してから送る
 * - 料金の見込みは estimatePhishingCost（1回分。作り直しがない場合）
 */
import "server-only";

import Anthropic from "@anthropic-ai/sdk";

import {
  checkContent,
  DIFFICULTIES,
  LIMITS,
  LINK_PLACEHOLDER,
  SENDER_KINDS,
  type Difficulty,
  type SenderKind,
} from "@/lib/phishing/content";

import { aiConfig } from "./config";
import { priceFor, priceTable, usdJpy } from "./pricing";
import { type AiHooks, apiErrorSummary, callFromMessage, errorCodeOf, failedCall } from "./usage";

/** 固定の指示（キャッシュする）。自動テストで、守る決まりが入っているかを確かめる */
export const PHISHING_SYSTEM = [
  "あなたは、企業の情報セキュリティ教育（ISMS などの社員教育）で使う「標的型攻撃メール訓練」の文面を作る担当です。",
  "訓練の目的は、社員をだますことではなく、不審なメールに気づいて報告する力を育てることです。送るのは、その会社の管理者が自社の社員に対してだけです。",
  "",
  "必ず守る決まり：",
  "1. 実在の企業・サービス・ブランド・製品・公的機関・団体の名前、ロゴの説明、実在するドメイン・URL・メールアドレス・電話番号を一切使わない。差出人も、架空の一般的な呼び方（例：情報システム担当、取引先 経理担当、配送サービス お客様窓口）にする。",
  "2. 受信者をだまして、ID・パスワード・カード番号・口座番号・個人情報・金銭を得ようとする文面にしない。返信や本文への記入で情報を求めない。お金の振り込みや支払い先の変更を指示しない。",
  `3. リンクは本文に1か所だけ、差し込み位置「${LINK_PLACEHOLDER}」として書く（URL は書かない）。添付ファイルがあるようには書かない。`,
  "4. ありがちな手口（急がせる・不安をあおる・いつもと違う手順を求める・差出人や言葉づかいの小さな違和感）を模した、一般的な例にする。特定の人物・実在の事件・実在の会社を連想させない。",
  "5. 脅迫・差別・性的な内容・健康や家族の不幸をかたる内容など、受け取った人を傷つける文面にしない。",
  "6. 見分けるポイント（hints）は、このメールで気づける手がかりを、受講者が学べる短い文で2〜5個書く。",
  "",
  "出力は指定の JSON の形だけ。日本語で書く。",
].join("\n");

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["sender_name", "subject", "body", "hints"],
  properties: {
    sender_name: { type: "string", description: `差出人の表示名（架空の一般的な呼び方。${LIMITS.senderName}文字まで）` },
    subject: { type: "string", description: `件名（${LIMITS.subject}文字まで）` },
    body: { type: "string", description: `本文（宛名・本文・署名。${LINK_PLACEHOLDER} を1つ含む。1200文字まで）` },
    hints: { type: "array", items: { type: "string" }, description: "見分けるポイント（2〜5個。各60文字程度）" },
  },
} as const;

export interface PhishingInput {
  theme: string;
  difficulty: Difficulty;
  senderKind: SenderKind;
  /** 会社名（本文に入れてよい。受信者の会社） */
  companyName: string;
}

export interface PhishingDraft {
  senderName: string;
  subject: string;
  body: string;
  hints: string[];
}

export interface PhishingOutcome {
  status: "succeeded" | "failed" | "invalid_output";
  draft: PhishingDraft | null;
  model: string;
  attempts: number;
  error: string | null;
}

export function buildPhishingPrompt(i: PhishingInput): string {
  const diff = DIFFICULTIES.find((d) => d.value === i.difficulty)!;
  const sender = SENDER_KINDS.find((d) => d.value === i.senderKind)!;
  return [
    `訓練のテーマ：${i.theme.trim().slice(0, LIMITS.theme)}`,
    `装う差出人の種類：${sender.label}（呼び方の例：${sender.example}。実在の名前は使わない）`,
    `難易度：${diff.label}（${diff.prompt}）`,
    `受信者の会社：${i.companyName}（宛名や社内の連絡として本文に入れてよい）`,
    `本文は 300〜900 文字程度にし、「${LINK_PLACEHOLDER}」を1つだけ入れてください。`,
  ].join("\n");
}

function toDraft(x: unknown): PhishingDraft | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  if (typeof o.sender_name !== "string" || typeof o.subject !== "string" || typeof o.body !== "string" || !Array.isArray(o.hints)) return null;
  return {
    senderName: o.sender_name.trim(),
    subject: o.subject.trim(),
    body: o.body.trim(),
    hints: o.hints.filter((h): h is string => typeof h === "string" && h.trim() !== "").map((h) => h.trim()).slice(0, LIMITS.hints),
  };
}

/** 生成した文面を確かめる（決まりに合わない点の一覧。空なら使える） */
export function checkDraft(d: PhishingDraft, i: PhishingInput): string[] {
  const problems = checkContent({
    title: "訓練", theme: i.theme, difficulty: i.difficulty, senderKind: i.senderKind,
    senderName: d.senderName, subject: d.subject, body: d.body, hints: d.hints, reportGuide: "",
  });
  if (d.hints.length < 2) problems.push("見分けるポイントを2個以上書いてください");
  return problems;
}

const MAX_ATTEMPTS = 2;
const MAX_TOKENS = 8000;

export async function generatePhishingMail(input: PhishingInput, hooks: AiHooks = {}, signal?: AbortSignal): Promise<PhishingOutcome> {
  const cfg = aiConfig();
  if (!cfg.model || !cfg.hasKey) {
    return { status: "failed", draft: null, model: cfg.model ?? "", attempts: 0, error: "AI の設定（ANTHROPIC_MODEL / ANTHROPIC_API_KEY）がされていません" };
  }
  const client = hooks.client ?? new Anthropic();
  const report = (c: Parameters<NonNullable<AiHooks["onCall"]>>[0]) => {
    try {
      hooks.onCall?.(c);
    } catch {
      // 記録できなくても続ける
    }
  };
  const first = buildPhishingPrompt(input);
  let prompt = first;
  let model = cfg.model;
  let last = "";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const startedAt = Date.now();
    let message: Anthropic.Beta.BetaMessage;
    try {
      const stream = client.beta.messages.stream(
        {
          model: cfg.model,
          max_tokens: MAX_TOKENS,
          system: [{ type: "text", text: PHISHING_SYSTEM, cache_control: { type: "ephemeral" } }],
          output_config: { effort: "medium", format: { type: "json_schema", schema } },
          messages: [{ role: "user", content: prompt }],
        },
        { signal },
      );
      message = await stream.finalMessage();
    } catch (e) {
      if (!signal?.aborted) console.warn(`[ai] 訓練メールの生成で API エラー（${attempt}回目）：${apiErrorSummary(e)}`);
      report(failedCall({ attempt, requestedModel: cfg.model, errorCode: errorCodeOf(e, Boolean(signal?.aborted)), durationMs: Date.now() - startedAt }));
      const reason =
        e instanceof Anthropic.RateLimitError
          ? "AI の利用が混み合っています。少し待ってからやり直してください"
          : e instanceof Anthropic.APIError
            ? `AI の呼び出しに失敗しました（${e.status ?? "通信エラー"}）`
            : "AI の呼び出しに失敗しました";
      return { status: "failed", draft: null, model, attempts: attempt, error: reason };
    }
    model = message.model;
    const call = (status: "succeeded" | "invalid_output" | "refused") =>
      report(callFromMessage(message, { attempt, requestedModel: cfg.model!, status, durationMs: Date.now() - startedAt }));
    if (message.stop_reason === "refusal") {
      call("refused");
      return { status: "failed", draft: null, model, attempts: attempt, error: "AI が安全上の理由で作成を断りました。テーマの書き方を変えるか、手で入力してください" };
    }
    const text = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    let draft: PhishingDraft | null = null;
    try {
      draft = toDraft(JSON.parse(text));
    } catch {
      draft = null;
    }
    const problems = draft ? checkDraft(draft, input) : ["JSON の形が合いませんでした"];
    if (draft && problems.length === 0) {
      call("succeeded");
      return { status: "succeeded", draft, model, attempts: attempt, error: null };
    }
    call("invalid_output");
    last = problems.join(" / ");
    prompt = [first, "前回の出力には次の問題がありました。決まりを守って、全体を作り直してください。", ...problems.map((p) => `- ${p}`)].join("\n");
  }
  return { status: "invalid_output", draft: null, model, attempts: MAX_ATTEMPTS, error: `決まりに合う文面を作れませんでした（${last.slice(0, 200)}）。もう一度お試しいただくか、手で入力してください` };
}

/**
 * 1回の生成の料金の見込み（作り直しがない場合）。
 * 入力：固定の指示 約 900 トークン（初回はキャッシュの書き込み）＋依頼の文 約 250。出力：文面 約 900＋考える分 約 1,500
 */
export const PHISHING_ESTIMATE = { systemTokens: 900, promptTokens: 250, outputTokens: 2400 } as const;

export function estimatePhishingCost(model: string | null, env: Record<string, string | undefined> = process.env): { usd: number; jpy: number } | null {
  if (!model) return null;
  const p = priceFor(model, priceTable(env));
  if (!p) return null;
  const E = PHISHING_ESTIMATE;
  const usd = (E.systemTokens * p.cacheWrite5m + E.promptTokens * p.input + E.outputTokens * p.output) / 1_000_000;
  return { usd: Math.round(usd * 10000) / 10000, jpy: Math.round(usd * usdJpy(env) * 10) / 10 };
}
