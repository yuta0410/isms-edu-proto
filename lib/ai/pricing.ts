/**
 * Claude API の料金の見込みの計算（API 使用量の画面と記録で使う）。
 *
 * 単価（米ドル／100万トークン。通常の呼び出し。バッチ・高速モード・US 限定の推論は使っていないので入れない）
 *   出典：https://platform.claude.com/docs/en/about-claude/pricing （確認日 2026-12-05。ページに更新日の記載なし）
 *   - 入力・5分キャッシュの書き込み・1時間キャッシュの書き込み・キャッシュの読み取り・出力の5種類
 *   - Claude Haiku 5.5 は、1回の依頼の入力（キャッシュの読み書きを含む）が 100,000 トークンを超えると高い単価
 *
 * 単価と為替は設定で変えられる（コードを変えずに直せるように）：
 *   AI_PRICING_JSON  単価の上書き。例 {"claude-opus-5-5":{"input":4,"output":20,"cacheWrite5m":5,"cacheWrite1h":8,"cacheRead":0.2}}
 *                    （ここにないモデルは下の既定の単価を使う）
 *   AI_USD_JPY       円に直すときの為替（1ドルの円。既定 150。画面の円はこの値で計算した見込み）
 * 記録（ai_api_calls.cost_usd）には、呼び出した時点の単価で計算したドルの見込みを残す。
 * 単価のないモデルは 0 ドルで記録し、画面で「単価未設定」と出す。
 */

export const PRICING_SOURCE = {
  url: "https://platform.claude.com/docs/en/about-claude/pricing",
  checkedOn: "2026-12-05",
} as const;

export interface ModelPrice {
  /** 入力（キャッシュを使わない分） */
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  /** 入力がこのトークン数を超えた依頼は long の単価（Haiku 5.5） */
  longContextOver?: number;
  long?: Omit<ModelPrice, "longContextOver" | "long">;
}

/** 既定の単価（米ドル／100万トークン。出典は上） */
export const DEFAULT_PRICES: Record<string, ModelPrice> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 },
  "claude-haiku-5-5": {
    input: 0.1, output: 0.5, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01,
    longContextOver: 100_000,
    long: { input: 0.5, output: 2.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05 },
  },
};

const DEFAULT_USD_JPY = 150;

function isPrice(v: unknown): v is ModelPrice {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return ["input", "output", "cacheWrite5m", "cacheWrite1h", "cacheRead"].every(
    (k) => typeof o[k] === "number" && Number.isFinite(o[k]) && (o[k] as number) >= 0,
  );
}

/** 設定（AI_PRICING_JSON）を反映した単価の表。形が正しくないモデルの指定は使わない */
export function priceTable(env: Record<string, string | undefined> = process.env): Record<string, ModelPrice> {
  const table = { ...DEFAULT_PRICES };
  const raw = env.AI_PRICING_JSON?.trim();
  if (!raw) return table;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [model, p] of Object.entries(parsed)) if (isPrice(p)) table[model] = p;
  } catch {
    console.warn("[ai] AI_PRICING_JSON を読み取れないため、既定の単価を使います");
  }
  return table;
}

export function usdJpy(env: Record<string, string | undefined> = process.env): number {
  const n = Number.parseFloat(env.AI_USD_JPY ?? "");
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_USD_JPY;
}

/** モデル名から単価を探す（日付つきの名前 claude-xxx-20260101 も、先頭が一致すれば同じ単価） */
export function priceFor(model: string, table: Record<string, ModelPrice> = priceTable()): ModelPrice | null {
  if (table[model]) return table[model];
  const key = Object.keys(table)
    .filter((k) => model.startsWith(`${k}-`))
    .sort((a, b) => b.length - a.length)[0];
  return key ? table[key] : null;
}

/** 1回分（1つのモデルの試行）のトークン数 */
export interface TokenUsage {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  /** キャッシュの書き込み（内訳がわからない分は5分として計算） */
  cacheWrite5m: number;
  cacheWrite1h: number;
}

/** 1回分の料金の見込み（ドル）。単価のないモデルは null */
export function costUsd(u: TokenUsage, table: Record<string, ModelPrice> = priceTable()): number | null {
  const base = priceFor(u.model, table);
  if (!base) return null;
  const prompt = u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
  const p = base.long && base.longContextOver !== undefined && prompt > base.longContextOver ? base.long : base;
  const usd =
    (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite5m * p.cacheWrite5m + u.cacheWrite1h * p.cacheWrite1h) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}
