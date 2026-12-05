// 書き出しの依頼と結果の受け渡しの決まり。本線の docs/render-contract.md（contract_version 1）と
// lib/render/contract.ts に合わせる（違いがあれば向こうを正とする）
// - 依頼：POST /render（Authorization: Bearer {RENDER_WORKER_SECRET}）→ すぐ 202
// - 結果：callbackUrl に POST。本文 { jobId, status, durationSec, sizeBytes, renderSeconds, chapters, error }、
//         X-Render-Signature: sha256=<HMAC-SHA256(本文のバイト列, RENDER_CALLBACK_SECRET) の16進>
//         VERCEL_PROTECTION_BYPASS があれば x-vercel-protection-bypass ヘッダーも付ける（Preview の保護を通す）
import { createHmac, timingSafeEqual } from "node:crypto";
import type { VoiceConfig } from "../pipeline/tts/provider.ts";
import type { SourceCourse } from "../src/types.ts";

export const CONTRACT_VERSION = 1;

export type RenderOutput = {
  /** 書き出し先のバケット（ALLOWED_BUCKETS にあるものだけ） */
  bucket: string;
  /** MP4 の保存場所（本線は videos/<会社の ID か shared>/<版の ID>/<jobId>.mp4） */
  key: string;
  /** chapters.json の保存場所（本線の決まりにはない項目。省くと key の .mp4 を .chapters.json に替えたもの） */
  chaptersKey?: string;
  /** 表紙の静止画（PNG）の保存場所（本線の決まりにはない項目。省くと作らない） */
  posterKey?: string;
};

/** 教材の中身（本線の RenderLesson。video/src/types.ts の SourceCourse ＋ チャプター・出典） */
export type RenderLesson = SourceCourse & {
  chapters: { index: number; title: string }[];
  public_sources: string[];
  policy: null;
};

export type RenderRequest = {
  contract_version: typeof CONTRACT_VERSION;
  jobId: string;
  tenantId: string | null;
  courseVersionId: string;
  contentHash: string;
  lesson: RenderLesson;
  /** ナレーションの声（data/voice.json と同じ形） */
  voice: VoiceConfig;
  output: RenderOutput;
  callbackUrl: string;
};

export type Chapter = { index: number; title: string; start: number; end: number };

export type CallbackBody = {
  jobId: string;
  status: "succeeded" | "failed";
  durationSec: number | null;
  sizeBytes: number | null;
  renderSeconds: number | null;
  chapters: Chapter[] | null;
  error: string | null;
};

/** 依頼ごとの記録（R2 の render-jobs/<jobId>/state.json） */
export type JobState = {
  jobId: string;
  status: "queued" | "running" | "succeeded" | "failed";
  receivedAt: string;
  startedAt?: string;
  finishedAt?: string;
  execution?: string;
  result?: CallbackBody;
  callback?: { attempts: number; ok: boolean; status?: number; at: string };
};

export const STATE_PREFIX = "render-jobs/";
export const requestKey = (jobId: string) => `${STATE_PREFIX}${jobId}/request.json`;
export const stateKey = (jobId: string) => `${STATE_PREFIX}${jobId}/state.json`;

/** 本線は UUID。確認用に英数字・_・- の8〜100文字まで許す */
export const JOB_ID = /^[A-Za-z0-9_-]{8,100}$/;
const LESSON_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^(?!render-jobs\/)[A-Za-z0-9!_.*'()/-]{1,512}$/;
const LIMITS = { slides: 40, bullets: 12, text: 4000, quiz: 40, sources: 30 };

const isStr = (v: unknown, max = LIMITS.text): v is string => typeof v === "string" && v.length <= max;
const strList = (v: unknown, n: number) => Array.isArray(v) && v.length <= n && v.every((x) => isStr(x, 1000));
const num = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;

/** 書き出し先・結果の送り先として許すか（環境変数のリストで決める） */
const listEnv = (name: string) =>
  (process.env[name] ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export const callbackAllowed = (url: string) => {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  // 例 CALLBACK_ALLOWED_HOSTS=.vercel.app,isms-academy.vercel.app（先頭が . ならその下のすべて）
  return listEnv("CALLBACK_ALLOWED_HOSTS").some((h) => (h.startsWith(".") ? host.endsWith(h) : host === h));
};

const keyOk = (v: unknown, ext: string): v is string => isStr(v, 512) && KEY.test(v) && v.endsWith(ext) && !v.includes("..");

type Result = { ok: true; req: RenderRequest } | { ok: false; error: string };

/** 依頼の中身を確かめる。問題があれば理由（日本語）を返す */
export function validateRequest(body: unknown): Result {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.contract_version !== CONTRACT_VERSION) return { ok: false, error: `contract_version は ${CONTRACT_VERSION}` };
  if (!isStr(b.jobId) || !JOB_ID.test(b.jobId)) return { ok: false, error: "jobId は UUID（英数字・_・- の8〜100文字）" };
  if (b.tenantId !== null && !(isStr(b.tenantId) && UUID.test(b.tenantId))) return { ok: false, error: "tenantId は UUID か null" };
  if (!isStr(b.courseVersionId, 100)) return { ok: false, error: "courseVersionId がありません" };
  if (!isStr(b.contentHash) || !/^[0-9a-f]{64}$/i.test(b.contentHash)) return { ok: false, error: "contentHash は16進64文字" };

  const o = (b.output ?? {}) as Record<string, unknown>;
  if (!isStr(o.bucket) || !listEnv("ALLOWED_BUCKETS").includes(o.bucket.toLowerCase()))
    return { ok: false, error: "output.bucket は書き出してよいバケットではありません" };
  if (!keyOk(o.key, ".mp4")) return { ok: false, error: "output.key は .mp4 で終わる保存場所" };
  if (o.chaptersKey !== undefined && !keyOk(o.chaptersKey, ".json")) return { ok: false, error: "output.chaptersKey は .json で終わる保存場所" };
  if (o.posterKey !== undefined && !keyOk(o.posterKey, ".png")) return { ok: false, error: "output.posterKey は .png で終わる保存場所" };
  if (!isStr(b.callbackUrl, 2000) || !callbackAllowed(b.callbackUrl))
    return { ok: false, error: "callbackUrl は https で、許可された送り先だけ" };

  const v = (b.voice ?? {}) as Record<string, unknown>;
  if (v.provider !== "voicevox" || !isStr(v.speaker_name, 100) || !isStr(v.style_name, 100))
    return { ok: false, error: "voice は provider（voicevox）・speaker_name・style_name が必要" };
  if (!num(v.speed, 0.5, 2) || !num(v.pitch, -0.15, 0.15) || !num(v.intonation, 0, 2))
    return { ok: false, error: "voice の speed・pitch・intonation が範囲の外です" };
  if (v.credit !== null && !isStr(v.credit, 100)) return { ok: false, error: "voice.credit が正しくありません" };

  const c = (b.lesson ?? {}) as Record<string, unknown>;
  if (!isStr(c.id) || !LESSON_ID.test(c.id)) return { ok: false, error: "lesson.id は英小文字・数字・ハイフン（100文字まで）" };
  if (!isStr(c.title, 200) || !c.title.trim()) return { ok: false, error: "lesson.title がありません" };
  if (!Array.isArray(c.slides) || c.slides.length === 0 || c.slides.length > LIMITS.slides)
    return { ok: false, error: `lesson.slides は1〜${LIMITS.slides}枚` };
  for (const [i, s] of (c.slides as Record<string, unknown>[]).entries())
    if (!isStr(s?.title, 300) || !isStr(s?.narration) || !strList(s?.bullets, LIMITS.bullets))
      return { ok: false, error: `lesson.slides[${i}] の title・bullets・narration が正しくありません` };
  if (!Array.isArray(c.quiz) || c.quiz.length > LIMITS.quiz) return { ok: false, error: "lesson.quiz が正しくありません" };
  if (c.public_sources !== undefined && !strList(c.public_sources, LIMITS.sources))
    return { ok: false, error: "lesson.public_sources が正しくありません" };
  if (c.policy != null) return { ok: false, error: "lesson.policy は null（社内規定の内容はスライドの文章に入れる）" };

  const lesson: RenderLesson = {
    id: c.id,
    title: c.title,
    description: isStr(c.description) ? c.description : "",
    estimated_minutes: typeof c.estimated_minutes === "number" ? c.estimated_minutes : 10,
    keyword: isStr(c.keyword, 200) ? c.keyword : "",
    slides: c.slides as SourceCourse["slides"],
    quiz: (c.quiz as { question?: unknown; options?: unknown[] }[]).map((q) => ({
      question: String(q.question ?? ""),
      options: (q.options ?? []).map(String),
    })),
    chapters: Array.isArray(c.chapters) ? (c.chapters as RenderLesson["chapters"]) : [],
    public_sources: (c.public_sources as string[] | undefined) ?? [],
    policy: null,
  };
  return {
    ok: true,
    req: {
      contract_version: CONTRACT_VERSION,
      jobId: b.jobId,
      tenantId: (b.tenantId as string | null) ?? null,
      courseVersionId: b.courseVersionId,
      contentHash: b.contentHash,
      lesson,
      voice: {
        provider: "voicevox",
        speaker_name: v.speaker_name,
        style_name: v.style_name,
        speed: v.speed as number,
        pitch: v.pitch as number,
        intonation: v.intonation as number,
        credit: (v.credit as string | null) ?? null,
      } as VoiceConfig,
      output: {
        bucket: o.bucket,
        key: o.key,
        chaptersKey: (o.chaptersKey as string | undefined) ?? o.key.replace(/\.mp4$/, ".chapters.json"),
        ...(o.posterKey ? { posterKey: o.posterKey as string } : {}),
      },
      callbackUrl: b.callbackUrl,
    },
  };
}

/** Bearer の秘密の値を、長さによらず一定時間で比べる（本線の決まりで鍵は16文字以上） */
export function bearerOk(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || !header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice("Bearer ".length));
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 署名のヘッダーの値（"sha256=" ＋ 16進64文字） */
export const sign = (raw: string, secret: string) => `sha256=${createHmac("sha256", secret).update(raw, "utf8").digest("hex")}`;

export function signatureOk(raw: string, header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const expected = Buffer.from(sign(raw, secret));
  const given = Buffer.from(header.trim());
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * 結果を送る（3回まで。5秒・10秒あけて送り直す）。
 * 本線の決まりで、送り直すのは受け取る側が 5xx を返したか、つながらなかったときだけ（4xx は送り直しても同じ）
 */
export async function sendCallback(url: string, body: CallbackBody, secret: string) {
  const raw = JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json", "x-render-signature": sign(raw, secret) };
  const bypass = process.env.VERCEL_PROTECTION_BYPASS?.trim();
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  let last: number | undefined;
  let tried = 0;
  for (let attempt = 1; attempt <= 3; attempt++) {
    tried = attempt;
    try {
      const res = await fetch(url, { method: "POST", headers, body: raw, signal: AbortSignal.timeout(20_000) });
      last = res.status;
      if (res.ok) return { attempts: attempt, ok: true, status: res.status, at: new Date().toISOString() };
      if (res.status < 500) break;
    } catch {
      last = undefined;
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 5_000));
  }
  return { attempts: tried, ok: false, status: last, at: new Date().toISOString() };
}
