/**
 * 動画の視聴の記録（0016_video_watch.sql）の表示と CSV。DB は使わない（自動テストでも使う）
 */
import { toCsv } from "@/lib/usage-report";

/** 受講者一人ひとりの視聴の記録（会社の管理者だけが見る） */
export interface VideoWatchRow {
  memberName: string;
  memberEmail: string | null;
  department: string | null;
  /** 受講の状態（not_started / in_progress / completed など） */
  status: string;
  durationSec: number | null;
  /** 見た範囲の長さ（秒。重なりは1回と数える） */
  watchedSec: number;
  watchedPct: number | null;
  chaptersDone: number | null;
  chaptersTotal: number | null;
  /** 実際に再生した合計時間（秒。見直した分も足す） */
  playedSec: number;
  lastPosition: number | null;
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
  openCount: number;
  seekBlockedCount: number;
  videoCompletedAt: string | null;
}

/** OEM に出す企業ごとの集計（受講者個人は出さない） */
export interface VideoWatchTenantRow {
  tenantName: string;
  videoDeliveries: number;
  learners: number;
  viewers: number;
  completed: number;
  /** 平均の視聴した範囲（%）。視聴した人が5人未満のときは null（個人が分からないように） */
  avgWatchedPct: number | null;
  totalPlayedSec: number | null;
  avgPlayedSec: number | null;
}

export const ENROLLMENT_STATUS_LABEL: Record<string, string> = {
  not_started: "未受講",
  in_progress: "受講中",
  completed: "修了",
};

/** 秒を「m:ss」または「h:mm:ss」に */
export function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** 受講者ごとの視聴の記録の CSV（Excel で開けるよう BOM つき） */
export function videoWatchCsv(courseTitle: string, rows: VideoWatchRow[]): string {
  const head = [
    "教材", "受講者", "メール", "部署", "受講の状態", "動画の長さ（秒）", "見た範囲（秒）", "見た範囲（%）",
    "チャプター視聴済み", "チャプター数", "実際に再生した合計（秒）", "最後に見た位置（秒）", "初めて見た日時", "最後に見た日時",
    "開いた回数", "早送りしようとした回数", "最後まで見た日時",
  ];
  return toCsv([
    head,
    ...rows.map((r) => [
      courseTitle, r.memberName, r.memberEmail ?? "", r.department ?? "", ENROLLMENT_STATUS_LABEL[r.status] ?? r.status,
      r.durationSec ?? "", r.watchedSec, r.watchedPct ?? "", r.chaptersDone ?? "", r.chaptersTotal ?? "", r.playedSec,
      r.lastPosition ?? "", r.firstWatchedAt ?? "", r.lastWatchedAt ?? "", r.openCount, r.seekBlockedCount, r.videoCompletedAt ?? "",
    ]),
  ]);
}
