/**
 * 教材生成（Claude API）の設定。モデル名・最大トークン数などは環境変数から読む（コードに直書きしない）。
 *   ANTHROPIC_MODEL      使うモデル（必須。例：.env.local に設定）
 *   AI_MAX_TOKENS        1回の生成の出力の上限（既定 32000）
 *   AI_EFFORT            考える深さ low / medium / high / xhigh / max（既定 high）
 *   AI_FALLBACK_MODELS   安全上の理由で断られたとき引き受けるモデル（カンマ区切りで順に。例 claude-opus-5）。
 *                        未設定なら Anthropic の既定の代替モデル、none なら代替しない。
 *                        指定できるのは主モデルの allowed_fallback_models に含まれるモデルだけ
 *   AI_MAX_ATTEMPTS      形式が合わないときの再試行を含めた最大回数（既定 3）
 *   AI_RETRY_DEADLINE_SEC  作り直しを始めてよいのは開始から何秒までか（既定 150。API の上限 300 秒に収めるため）
 *   AI_MONTHLY_LIMIT_LIGHT / _STANDARD / _PREMIUM   プランごとの月の生成回数（既定 10 / 30 / 100）
 *   AI_MONTHLY_LIMIT_TRIAL    モニター期間中（会社の状態が trial）の月の回数（既定 100、プランに関係なく）
 *   AI_MONTHLY_LIMIT_PARTNER  OEM（パートナー）の月の回数（既定 100）
 *   AI_BURST_LIMIT / AI_BURST_MINUTES  同じ人が短時間に生成できる回数（既定 5 回 / 10 分）
 * 社内規定の解析（T13。lib/ai/policy-extract.ts・lib/dal/policies.ts）
 *   AI_TRANSCRIBE_MODEL       規定の本文を書き起こすモデル（既定 claude-haiku-5-5）
 *   AI_TRANSCRIBE_MAX_TOKENS  書き起こしの出力の上限（既定 32000、最大 64000）
 *   POLICY_MONTHLY_LIMIT      会社ごとの月の規定登録数（既定 10）
 *   POLICY_BURST_LIMIT        同じ人が10分間に登録できる数（既定 3）
 * API 使用量の料金の見込み（lib/ai/pricing.ts・docs/api-usage.md）
 *   AI_PRICING_JSON           モデルごとの単価の上書き（既定は Anthropic の料金ページの値）
 *   AI_USD_JPY                円に直す為替（既定 150）
 */
import "server-only";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AiEffort = (typeof EFFORTS)[number];

function int(v: string | undefined, fallback: number, min = 0): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

/** 代替モデルの指定："default"（Anthropic の既定）/ null（代替しない）/ モデル名の配列 */
function fallbacksFrom(v: string | undefined): "default" | null | string[] {
  const t = (v ?? "").trim();
  if (!t || t === "default") return "default";
  if (t === "none") return null;
  const list = [...new Set(t.split(",").map((x) => x.trim()).filter(Boolean))];
  return list.length > 0 ? list : "default";
}

export function aiConfig(env: NodeJS.ProcessEnv = process.env) {
  const effort = (EFFORTS as readonly string[]).includes(env.AI_EFFORT ?? "") ? (env.AI_EFFORT as AiEffort) : "high";
  return {
    model: env.ANTHROPIC_MODEL?.trim() || null,
    hasKey: Boolean(env.ANTHROPIC_API_KEY),
    maxTokens: int(env.AI_MAX_TOKENS, 32000, 1024),
    effort,
    fallbacks: fallbacksFrom(env.AI_FALLBACK_MODELS),
    maxAttempts: Math.min(int(env.AI_MAX_ATTEMPTS, 3, 1), 5),
    retryDeadlineMs: Math.min(int(env.AI_RETRY_DEADLINE_SEC, 150, 0), 240) * 1000,
    monthly: {
      light: int(env.AI_MONTHLY_LIMIT_LIGHT, 10),
      standard: int(env.AI_MONTHLY_LIMIT_STANDARD, 30),
      premium: int(env.AI_MONTHLY_LIMIT_PREMIUM, 100),
      trial: int(env.AI_MONTHLY_LIMIT_TRIAL, 100),
      partner: int(env.AI_MONTHLY_LIMIT_PARTNER, 100),
    },
    burst: { count: int(env.AI_BURST_LIMIT, 5, 1), minutes: int(env.AI_BURST_MINUTES, 10, 1) },
  };
}

/** 会社の月の上限。モニター期間中（status = trial）はプランに関係なく AI_MONTHLY_LIMIT_TRIAL */
export function monthlyLimitFor(tenant: { plan_code: string; status: string } | null, env: NodeJS.ProcessEnv = process.env): number {
  const m = aiConfig(env).monthly;
  if (!tenant) return m.partner;
  if (tenant.status === "trial") return m.trial;
  return tenant.plan_code === "light" ? m.light : tenant.plan_code === "premium" ? m.premium : m.standard;
}
