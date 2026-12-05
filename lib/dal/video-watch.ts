/**
 * 動画の視聴の記録（0016_video_watch.sql）。
 * - 会社の管理者：配信ごとの受講者一人ひとりの記録（app.video_watch_by_delivery。RLS で自社の行だけ）
 * - OEM：企業ごとの集計だけ（app.video_watch_by_tenant。受講者個人は出さない）
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext } from "@/lib/db";
import type { VideoWatchRow, VideoWatchTenantRow } from "@/lib/video-watch";

import type { DalContext } from "./context";

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const JST = (col: string) => `to_char(${col} at time zone 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI')`;

/** 配信の題名と、受講者ごとの視聴の記録（会社の管理者だけ。見えない配信・OEM は null） */
export async function getVideoWatchByDelivery(
  ctx: DalContext,
  deliveryId: string,
): Promise<{ title: string; rows: VideoWatchRow[] } | null> {
  if (ctx.isOem || !ctx.db.tenantId) return null;
  return withDbContext(ctx.db, async (tx) => {
    const d = await tx.execute<{ title: string }>(sql`select title from public.deliveries where id = ${deliveryId}`);
    if (!d.rows[0]) return null;
    const { rows } = await tx.execute<Record<string, unknown>>(sql`
      select w.member_name, w.member_email, w.department, w.status, w.duration_sec, w.watched_sec, w.watched_pct,
             w.chapters_done, w.chapters_total, w.played_sec, w.last_position,
             ${sql.raw(JST("w.first_watched_at"))} as first_watched_at,
             ${sql.raw(JST("w.last_watched_at"))} as last_watched_at,
             w.open_count, w.seek_blocked_count,
             ${sql.raw(JST("w.video_completed_at"))} as video_completed_at
        from app.video_watch_by_delivery(${deliveryId}) w`);
    return {
      title: d.rows[0].title,
      rows: rows.map((r) => ({
        memberName: String(r.member_name),
        memberEmail: (r.member_email as string | null) ?? null,
        department: (r.department as string | null) ?? null,
        status: String(r.status),
        durationSec: n(r.duration_sec),
        watchedSec: n(r.watched_sec) ?? 0,
        watchedPct: n(r.watched_pct),
        chaptersDone: n(r.chapters_done),
        chaptersTotal: n(r.chapters_total),
        playedSec: n(r.played_sec) ?? 0,
        lastPosition: n(r.last_position),
        firstWatchedAt: (r.first_watched_at as string | null) ?? null,
        lastWatchedAt: (r.last_watched_at as string | null) ?? null,
        openCount: n(r.open_count) ?? 0,
        seekBlockedCount: n(r.seek_blocked_count) ?? 0,
        videoCompletedAt: (r.video_completed_at as string | null) ?? null,
      })),
    };
  });
}

/** OEM：企業ごとの動画の視聴の集計（受講者個人は出さない。平均は視聴した人が5人以上のときだけ） */
export async function getVideoWatchByTenant(ctx: DalContext): Promise<VideoWatchTenantRow[]> {
  if (!ctx.isOem) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<Record<string, unknown>>(sql`select * from app.video_watch_by_tenant()`),
  );
  return rows.map((r) => ({
    tenantName: String(r.tenant_name),
    videoDeliveries: n(r.video_deliveries) ?? 0,
    learners: n(r.learners) ?? 0,
    viewers: n(r.viewers) ?? 0,
    completed: n(r.completed) ?? 0,
    avgWatchedPct: n(r.avg_watched_pct),
    totalPlayedSec: n(r.total_played_sec),
    avgPlayedSec: n(r.avg_played_sec),
  }));
}
