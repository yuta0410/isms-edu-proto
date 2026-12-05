/**
 * 動画教材（V06〜V08）。書き出した MP4 は Cloudflare R2（非公開）に置き、画面には期限付きの署名URLで渡す。
 * 動画の記録（course_videos）は RLS により、共通の動画は教材が見える人、会社の動画はその会社と担当 OEM にだけ見える。
 * 書き込みは運営のスクリプト（npm run video:upload）だけ（アプリの接続には書き込みの権限がない）。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext, type DbTx } from "@/lib/db";
import { presignGet, r2Config } from "@/lib/storage/r2";

import type { DalContext } from "./context";

/** 署名URLの期限（秒）。3分ほどの動画を止めながら見ても切れないよう長めにする（上限は 1 時間） */
const VIDEO_URL_SEC = 3600;
/**
 * 画面が URL を取り直す間隔（秒）。期限の10分前。
 * 確認のときだけ環境変数 VIDEO_URL_REFRESH_SEC で短くできる（20〜3000 秒。本番には入れない）
 */
function urlRefreshSec(): number {
  const n = Number(process.env.VIDEO_URL_REFRESH_SEC);
  return Number.isFinite(n) && n >= 20 && n <= VIDEO_URL_SEC - 600 ? Math.floor(n) : VIDEO_URL_SEC - 600;
}

export interface VideoChapter {
  index: number;
  title: string;
  start: number;
  end: number;
}

/** 画面に渡す動画の情報（URL は期限付き。R2 が設定されていなければ null） */
export interface VideoInfo {
  id: string;
  lessonId: string;
  /** 会社の動画ならその会社の slug（共通の動画は null） */
  tenantSlug: string | null;
  tenantName: string | null;
  url: string | null;
  posterUrl: string | null;
  /** 画面が url を取り直す間隔（秒。url の期限より短い） */
  urlRefreshSec: number;
  durationSec: number;
  chapters: VideoChapter[];
  voiceCredit: string | null;
  sha256: string;
  renderedAt: string | null;
  uploadedAt: string;
  /** 教材に新しい版が承認され、この動画の版が今の版でない（内容が古い） */
  stale: boolean;
}

interface VideoRow {
  id: string;
  lesson_id: string;
  tenant_slug: string | null;
  tenant_name: string | null;
  storage_path: string;
  poster_path: string | null;
  duration_sec: string | number;
  chapters: unknown;
  voice_credit: string | null;
  sha256: string;
  rendered_at: Date | null;
  uploaded_at: Date;
  stale: boolean;
}

/** DB に保存した chapters を、壊れた値を捨てて読む */
export function toChapters(v: unknown): VideoChapter[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((c) => {
    const x = (c ?? {}) as Record<string, unknown>;
    const index = Number(x.index);
    const start = Number(x.start);
    const end = Number(x.end);
    if (!Number.isInteger(index) || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
    return [{ index, title: typeof x.title === "string" ? x.title : `チャプター ${index}`, start, end }];
  });
}

function toInfo(r: VideoRow): VideoInfo {
  const stored = r2Config() !== null;
  return {
    id: r.id,
    lessonId: r.lesson_id,
    tenantSlug: r.tenant_slug,
    tenantName: r.tenant_name,
    url: stored ? presignGet(r.storage_path, { expiresSec: VIDEO_URL_SEC, contentType: "video/mp4" }) : null,
    posterUrl: stored && r.poster_path ? presignGet(r.poster_path, { expiresSec: VIDEO_URL_SEC, contentType: "image/png" }) : null,
    urlRefreshSec: urlRefreshSec(),
    durationSec: Number(r.duration_sec),
    chapters: toChapters(r.chapters),
    voiceCredit: r.voice_credit,
    sha256: r.sha256,
    renderedAt: r.rendered_at ? new Date(r.rendered_at).toISOString() : null,
    uploadedAt: new Date(r.uploaded_at).toISOString(),
    stale: r.stale === true,
  };
}

const SELECT = sql`
  select v.id, v.lesson_id, t.slug as tenant_slug, t.display_name as tenant_name, v.storage_path, v.poster_path,
         v.duration_sec, v.chapters, v.voice_credit, v.sha256, v.rendered_at, v.uploaded_at,
         coalesce(c.current_version_id <> v.course_version_id, false) as stale
    from public.course_videos v left join public.tenants t on t.id = v.tenant_id
    left join public.course_versions cv on cv.id = v.course_version_id
    left join public.courses c on c.id = cv.course_id`;

/**
 * 教材の版の動画（管理画面の確認用）。会社の管理者には自社の動画と共通の動画、OEM には担当する会社の動画と共通の動画。
 * 会社の動画を先、共通の動画を後に並べる
 */
export async function listVersionVideos(ctx: DalContext, versionId: string): Promise<VideoInfo[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<VideoRow & Record<string, unknown>>(sql`${SELECT}
     where v.course_version_id = ${versionId}
     order by v.tenant_id nulls last, t.slug`),
  );
  return rows.map(toInfo);
}

/** 動画のある教材の版（一覧で「動画あり」を出す・配信で動画を選べるようにする）。会社の管理者なら自社で使えるものだけ */
export async function listVideoVersionIds(ctx: DalContext): Promise<string[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ id: string }>(sql`select distinct course_version_id as id from public.course_videos`),
  );
  return rows.map((r) => r.id);
}

/** 配信（版と会社）で使う動画。会社の動画があればそれ、なければ共通の動画（DB の app.video_for と同じ選び方） */
export async function readDeliveryVideo(tx: DbTx, versionId: string, tenantId: string): Promise<VideoInfo | null> {
  const { rows } = await tx.execute<VideoRow & Record<string, unknown>>(sql`${SELECT}
     where v.course_version_id = ${versionId} and (v.tenant_id = ${tenantId} or v.tenant_id is null)
     order by v.tenant_id nulls last limit 1`);
  return rows[0] ? toInfo(rows[0]) : null;
}
