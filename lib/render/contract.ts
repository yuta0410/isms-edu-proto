/**
 * 動画の書き出し：アプリと書き出し用のサーバー（video/worker/）の受け渡しの形。詳しくは docs/render-contract.md。
 * 画面・DB・ネットワークに触らない関数だけ（自動テストからもそのまま読む）。
 *
 * - アプリ → サーバー：POST {RENDER_WORKER_URL}/render（Authorization: Bearer {RENDER_WORKER_SECRET}）。本文は RenderRequest
 * - サーバー → アプリ：POST {callbackUrl}（X-Render-Signature: sha256=<HMAC-SHA256(本文, RENDER_CALLBACK_SECRET) の16進>）。本文は RenderCallback
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { deckPublicSources } from "@/lib/sources";
import type { SlideDeck, SlideLayout } from "@/lib/types";

type Env = Record<string, string | undefined>;

/** 受け渡しの形の版（形を変えたら上げる） */
export const RENDER_CONTRACT_VERSION = 1;

/** ナレーションの声（video/data/voice.json と同じ。声を変えるときは両方を直す） */
export const RENDER_VOICE = {
  provider: "voicevox",
  speaker_name: "No.7",
  style_name: "アナウンス",
  speed: 1.0,
  pitch: 0,
  intonation: 1.0,
  credit: "VOICEVOX:No.7",
} as const;
export type RenderVoice = typeof RENDER_VOICE;
/** DB（render_jobs.voice）に残す声の名前 */
export const voiceLabel = (v: RenderVoice = RENDER_VOICE) => `${v.provider}:${v.speaker_name}/${v.style_name}`;

/** video/src/types.ts の SourceSlide と同じ形 */
export interface LessonSlide {
  title: string;
  bullets: string[];
  narration: string;
  layout?: SlideLayout;
  visual?: string;
  emphasis?: string[];
}

/** 動画のチャプター（はじめに → スライドごと → まとめ。video/src/script/buildScript.ts と同じ並び） */
export interface LessonChapter {
  index: number;
  title: string;
}

/**
 * 教材の中身（video/src/types.ts の SourceCourse と同じ形）＋ チャプターと出典。
 * スライドの文章・ナレーションの台本（narration）・チャプターは、承認した版1つから作る（AI で作り直さない）
 */
export interface RenderLesson {
  id: string;
  title: string;
  description: string;
  estimated_minutes: number;
  keyword: string;
  slides: LessonSlide[];
  /** 確認テストの問題数を読み上げるために使う（正解・解説は渡さない） */
  quiz: { question: string; options: string[] }[];
  chapters: LessonChapter[];
  /** 出典（公開資料）の表示。クレジットの場面に出す（「〜を基に作成」の形。lib/sources.ts） */
  public_sources: string[];
  /** 社内規定の強調（video/src/types.ts の SourcePolicy）。今は渡さない（規定の内容はスライドの文章に入っている） */
  policy: null;
}

export interface RenderRequest {
  contract_version: typeof RENDER_CONTRACT_VERSION;
  jobId: string;
  /** 会社の ID。OEM・運営の依頼は null（共通の動画になる） */
  tenantId: string | null;
  courseVersionId: string;
  /** 承認した版の中身のハッシュ（SHA-256）。同じハッシュなら同じ動画になる */
  contentHash: string;
  lesson: RenderLesson;
  voice: RenderVoice;
  /** 書き出した MP4 を置く場所（Cloudflare R2・非公開） */
  output: { bucket: string; key: string };
  callbackUrl: string;
}

export interface RenderCallbackChapter {
  index: number;
  title: string;
  start: number;
  end: number;
}

export interface RenderCallback {
  jobId: string;
  status: "succeeded" | "failed";
  durationSec: number | null;
  sizeBytes: number | null;
  renderSeconds: number | null;
  chapters: RenderCallbackChapter[] | null;
  error: string | null;
}

/** 版のスライドから、動画のチャプターを作る */
export function lessonChapters(slides: { title: string }[]): LessonChapter[] {
  return [
    { index: 0, title: "はじめに" },
    ...slides.map((s, i) => ({ index: i + 1, title: s.title })),
    { index: slides.length + 1, title: "まとめ" },
  ];
}

/** 承認した版の中身（教材の形）から、サーバーに渡す教材の中身を作る */
export function buildRenderLesson(deck: SlideDeck, meta: { lessonId: string }): RenderLesson {
  const slides: LessonSlide[] = deck.slides.map((s) => ({
    title: s.title,
    bullets: s.bullets,
    narration: s.narration,
    ...(s.layout ? { layout: s.layout } : {}),
    ...(s.visual ? { visual: s.visual } : {}),
    ...(s.emphasis && s.emphasis.length > 0 ? { emphasis: s.emphasis } : {}),
  }));
  return {
    id: meta.lessonId,
    title: deck.title || deck.keyword,
    description: deck.description ?? "",
    estimated_minutes: deck.estimated_minutes ?? 10,
    keyword: deck.keyword,
    slides,
    quiz: deck.quiz.map((q) => ({ question: q.question, options: q.options })),
    chapters: lessonChapters(slides),
    public_sources: deckPublicSources(deck.slides),
    policy: null,
  };
}

/** 本文の署名（HMAC-SHA256・16進）。ヘッダーには "sha256=" を付けて入れる */
export function signBody(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

/** 署名を確かめる（長さの違い・形の違いは false。時間の差で中身が分からない比べ方） */
export function verifySignature(body: string, header: string | null, secret: string): boolean {
  if (!header || !secret) return false;
  const expected = Buffer.from(signBody(body, secret));
  const given = Buffer.from(header.trim());
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** サーバーからの完了の知らせを読む。形が違えば null */
export function parseCallback(body: string): RenderCallback | null {
  let x: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    x = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof x.jobId !== "string" || !UUID.test(x.jobId)) return null;
  if (x.status !== "succeeded" && x.status !== "failed") return null;
  const chapters = Array.isArray(x.chapters)
    ? x.chapters.flatMap((c) => {
        const o = (c ?? {}) as Record<string, unknown>;
        const index = finite(o.index);
        const start = finite(o.start);
        const end = finite(o.end);
        if (index === null || !Number.isInteger(index) || start === null || end === null || end <= start || start < 0) return [];
        return [{ index, title: typeof o.title === "string" ? o.title.slice(0, 200) : `チャプター ${index}`, start, end }];
      })
    : null;
  const cb: RenderCallback = {
    jobId: x.jobId.toLowerCase(),
    status: x.status,
    durationSec: finite(x.durationSec),
    sizeBytes: finite(x.sizeBytes),
    renderSeconds: finite(x.renderSeconds),
    chapters,
    error: typeof x.error === "string" ? x.error.slice(0, 500) : null,
  };
  if (cb.status === "succeeded") {
    if (!cb.durationSec || cb.durationSec <= 0 || cb.durationSec > 7200) return null;
    if (!cb.sizeBytes || cb.sizeBytes <= 0 || !Number.isInteger(cb.sizeBytes)) return null;
    if (!cb.chapters || cb.chapters.length === 0 || cb.chapters.length > 100) return null;
    if (cb.chapters.some((c) => c.end > cb.durationSec! + 0.5)) return null;
  }
  return cb;
}

/** 書き出し用のサーバーの設定（環境変数）。足りなければ null */
export interface RenderConfig {
  workerUrl: string;
  workerSecret: string;
  callbackSecret: string;
  /** これより長く「待ち」「書き出し中」のままの依頼は、次の依頼のときに時間切れの失敗にする（分） */
  timeoutMinutes: number;
  /** サーバーが混んでいる（429）ときに依頼し直す回数の上限（RENDER_RETRY_MAX。既定10） */
  retryMaxAttempts: number;
  /** 依頼し直すまでの秒数の範囲（Retry-After をこの範囲に収める。既定 30〜600 秒） */
  retryMinSec: number;
  retryMaxSec: number;
}

export function renderConfig(env: Env = process.env): RenderConfig | null {
  const workerUrl = env.RENDER_WORKER_URL?.trim().replace(/\/+$/, "");
  const workerSecret = env.RENDER_WORKER_SECRET ?? "";
  const callbackSecret = env.RENDER_CALLBACK_SECRET ?? "";
  if (!workerUrl || workerSecret.length < 16 || callbackSecret.length < 16) return null;
  try {
    const u = new URL(workerUrl);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))) return null;
  } catch {
    return null;
  }
  const t = Number(env.RENDER_TIMEOUT_MINUTES);
  const m = Number(env.RENDER_RETRY_MAX);
  return {
    workerUrl,
    workerSecret,
    callbackSecret,
    timeoutMinutes: Number.isFinite(t) && t >= 5 && t <= 1440 ? Math.floor(t) : 120,
    retryMaxAttempts: Number.isInteger(m) && m >= 1 && m <= 100 ? m : 10,
    retryMinSec: 30,
    retryMaxSec: 600,
  };
}

/**
 * 書き出しの料金の見込み（Google Cloud）。単価は環境変数 RENDER_COST_USD_PER_HOUR（書き出し1時間あたりのドル）。
 * 既定 0.63 ドル：Cloud Run Jobs で 8 vCPU・16 GiB を1時間使ったときの目安（vCPU 0.000018 ドル/秒・メモリ 0.000002 ドル/GiB 秒。
 * 8 × 0.000018 ＋ 16 × 0.000002 ＝ 0.000176 ドル/秒。書き出し用のサーバーの今の構成。video/worker/README.md）。
 * 実際の構成・地域・無料枠で変わるので、決まったら設定で直す
 */
export function renderCostUsdPerHour(env: Env = process.env): number {
  const n = Number(env.RENDER_COST_USD_PER_HOUR);
  return Number.isFinite(n) && n >= 0 && n <= 1000 && env.RENDER_COST_USD_PER_HOUR?.trim() ? n : 0.63;
}

export function renderCostUsd(renderSeconds: number, env: Env = process.env): number {
  return (Math.max(renderSeconds, 0) / 3600) * renderCostUsdPerHour(env);
}
