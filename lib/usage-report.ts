/**
 * API 使用量の画面の期間と CSV（サーバー・ブラウザ・自動テストで共通。DB は使わない）。
 * 期間は日本時間の日付で決める（今月・先月・任意の期間。任意の期間は終わりの日を含む）。
 */

export type PeriodKind = "this" | "last" | "custom";

export interface Period {
  kind: PeriodKind;
  /** 日本時間の日付（YYYY-MM-DD。to は含む） */
  fromDate: string;
  toDate: string;
  /** DB に渡す範囲（from 以上 to 未満） */
  from: Date;
  to: Date;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** 任意の期間の長さの上限（日） */
export const MAX_PERIOD_DAYS = 366;

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** 日本時間の日付の 0 時を表す時刻 */
export function jstMidnight(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) - JST_OFFSET_MS);
}

function validDate(s: string | undefined): s is string {
  if (!s || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** 画面の指定（?period=this|last|custom&from=&to=）から期間を作る。正しくない指定は今月にする */
export function resolvePeriod(params: { period?: string; from?: string; to?: string }, now: Date = new Date()): Period {
  const j = new Date(now.getTime() + JST_OFFSET_MS);
  const y = j.getUTCFullYear();
  const m = j.getUTCMonth() + 1;
  const thisStart = ymd(y, m, 1);
  const today = ymd(y, m, j.getUTCDate());
  const make = (kind: PeriodKind, fromDate: string, toDate: string): Period => ({
    kind, fromDate, toDate, from: jstMidnight(fromDate), to: jstMidnight(addDays(toDate, 1)),
  });
  if (params.period === "last") {
    const ly = m === 1 ? y - 1 : y;
    const lm = m === 1 ? 12 : m - 1;
    return make("last", ymd(ly, lm, 1), addDays(thisStart, -1));
  }
  if (params.period === "custom" && validDate(params.from) && validDate(params.to) && params.from <= params.to) {
    const days = (jstMidnight(params.to).getTime() - jstMidnight(params.from).getTime()) / 86_400_000;
    if (days < MAX_PERIOD_DAYS) return make("custom", params.from, params.to);
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { ...make("this", thisStart, ymd(y, m, lastDay)), toDate: today };
}

/** 円の見込み（1円未満は四捨五入） */
export const toJpy = (usd: number, rate: number) => Math.round(usd * rate);

/** CSV の1項目（Excel で開けるよう、必要なときだけ " で囲む。式として読まれないよう = + - @ で始まる文字の前に ' を付ける） */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  // 先頭の BOM は Excel で文字化けさせないため
  return "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export interface UsageCsvRow {
  tenantName: string;
  tenantSlug: string | null;
  generations: number;
  calls: number;
  failedCalls: number;
  retries: number;
  fallbacks: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

/** 企業ごとの一覧の CSV（料金はすべて見込み） */
export function usageCsv(period: Period, rate: number, rows: UsageCsvRow[]): string {
  const head = [
    "期間（開始）", "期間（終了）", "企業", "企業ID", "教材の生成（回）", "API 呼び出し（回）", "失敗（回）", "作り直し（回）",
    "代替モデル（回）", "入力トークン", "出力トークン", "キャッシュ読み取りトークン", "キャッシュ書き込みトークン",
    "料金の見込み（USD）", `料金の見込み（円・1ドル=${rate}円）`,
  ];
  return toCsv([
    head,
    ...rows.map((r) => [
      period.fromDate, period.toDate, r.tenantName, r.tenantSlug ?? "", r.generations, r.calls, r.failedCalls, r.retries,
      r.fallbacks, r.inputTokens, r.outputTokens, r.cacheReadTokens, r.cacheWriteTokens, r.costUsd.toFixed(6), toJpy(r.costUsd, rate),
    ]),
  ]);
}

export const FEATURE_LABELS: Record<string, string> = {
  deck_generate: "教材の生成",
  deck_customize: "自社規定の差し込み",
  standard_deck: "標準教材の作成（運営）",
  policy_extract: "社内規定の読み取り（ルールの抽出）",
  policy_transcribe: "社内規定の読み取り（本文の書き起こし）",
  phishing_mail: "標的型メール訓練の文面",
};
