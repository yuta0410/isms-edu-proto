"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listVideoWatchAction } from "@/app/admin/distribution/actions";
import { ENROLLMENT_STATUS_LABEL, formatDuration, type VideoWatchRow } from "@/lib/video-watch";

/** 配信ごとの、受講者一人ひとりの動画の視聴の記録（会社の管理者だけ。CSV でも書き出せる） */
export function VideoWatchDialog({ delivery, onClose }: { delivery: { id: string; title: string } | null; onClose: () => void }) {
  return (
    <Dialog open={delivery !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>動画の視聴の記録</DialogTitle>
          <DialogDescription>
            「{delivery?.title}」の受講者ごとの記録です。見た範囲は重なりを1回と数え、実際に再生した時間は見直した分も足します（再生速度は1倍に固定）。
          </DialogDescription>
        </DialogHeader>
        {delivery && (
          <>
            <div className="flex justify-end">
              <a href={`/api/video-watch/csv?delivery=${delivery.id}`} download>
                <Button size="sm" variant="outline" className="gap-2">
                  <Download className="size-3.5" />
                  CSV で書き出す
                </Button>
              </a>
            </div>
            <Rows key={delivery.id} deliveryId={delivery.id} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Rows({ deliveryId }: { deliveryId: string }) {
  const [rows, setRows] = useState<VideoWatchRow[] | null | "error">(null);
  useEffect(() => {
    let alive = true;
    void listVideoWatchAction(deliveryId).then((r) => alive && setRows(r ?? "error"));
    return () => {
      alive = false;
    };
  }, [deliveryId]);
  if (rows === null) return <p className="text-sm text-muted-foreground">読み込んでいます…</p>;
  if (rows === "error") return <p className="text-sm text-muted-foreground">この配信の記録は見られません。</p>;
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">この配信の受講者はまだいません。</p>;
  return (
    <div className="max-h-[28rem] overflow-auto border-y">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>受講者</TableHead>
            <TableHead>状態</TableHead>
            <TableHead className="text-right">見た範囲</TableHead>
            <TableHead className="text-right">チャプター</TableHead>
            <TableHead className="text-right">再生した合計</TableHead>
            <TableHead className="text-right">最後の位置</TableHead>
            <TableHead>初めて／最後に見た日時</TableHead>
            <TableHead className="text-right">開いた回数</TableHead>
            <TableHead className="text-right">早送りしようとした回数</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow key={i}>
              <TableCell>
                <span className="block font-medium">{r.memberName}</span>
                {r.department && <span className="text-xs text-muted-foreground">{r.department}</span>}
              </TableCell>
              <TableCell>
                {r.videoCompletedAt ? (
                  <Badge variant="success">最後まで視聴</Badge>
                ) : (
                  <Badge variant="muted">{ENROLLMENT_STATUS_LABEL[r.status] ?? r.status}</Badge>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {r.watchedPct === null ? "—" : `${r.watchedPct}%`}
                <span className="ml-1 text-xs text-muted-foreground">{`（${formatDuration(r.watchedSec)} / ${formatDuration(r.durationSec)}）`}</span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {r.chaptersTotal === null ? "—" : `${r.chaptersDone ?? 0} / ${r.chaptersTotal}`}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatDuration(r.playedSec)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatDuration(r.lastPosition)}</TableCell>
              <TableCell className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                {r.firstWatchedAt ? `${r.firstWatchedAt} ／ ${r.lastWatchedAt}` : "まだ見ていません"}
              </TableCell>
              <TableCell className="text-right tabular-nums">{r.openCount}</TableCell>
              <TableCell className="text-right tabular-nums">{r.seekBlockedCount}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
