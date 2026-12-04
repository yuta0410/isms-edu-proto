"use client";

import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listMailLogsAction } from "@/app/admin/distribution/actions";
import type { MailLogRow } from "@/lib/dal/delivery-writes";

const KIND: Record<string, string> = {
  delivery: "配信の案内",
  auto_reminder: "自動リマインド",
  manual_reminder: "手動リマインド",
  link_request: "リンク再発行",
};
const STATUS: Record<string, { label: string; variant: "success" | "destructive" | "muted" | "warning" }> = {
  sent: { label: "送信済み", variant: "success" },
  failed: { label: "失敗", variant: "destructive" },
  skipped_no_email: { label: "メールなし", variant: "muted" },
  skipped_quota: { label: "上限で未送信", variant: "warning" },
};

/** 配信ごとのメール送信履歴（証跡にも使う） */
export function MailLogDialog({ delivery, onClose }: { delivery: { id: string; title: string } | null; onClose: () => void }) {
  return (
    <Dialog open={delivery !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>送信履歴</DialogTitle>
          <DialogDescription>「{delivery?.title}」で送ったメールの記録です（新しい順・最大500件）。記録は変更・削除できません。</DialogDescription>
        </DialogHeader>
        {delivery && <Logs key={delivery.id} deliveryId={delivery.id} />}
      </DialogContent>
    </Dialog>
  );
}

function Logs({ deliveryId }: { deliveryId: string }) {
  const [rows, setRows] = useState<MailLogRow[] | null>(null);
  useEffect(() => {
    let alive = true;
    void listMailLogsAction(deliveryId).then((r) => alive && setRows(r));
    return () => {
      alive = false;
    };
  }, [deliveryId]);
  if (!rows) return <p className="text-sm text-muted-foreground">読み込んでいます…</p>;
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">この配信で送ったメールはまだありません。</p>;
  return (
    <div className="max-h-96 overflow-auto border-y">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>日時</TableHead>
            <TableHead>受講者</TableHead>
            <TableHead>種類</TableHead>
            <TableHead>宛先</TableHead>
            <TableHead>結果</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r, i) => (
            <TableRow key={i}>
              <TableCell className="whitespace-nowrap tabular-nums text-muted-foreground">{r.created_at}</TableCell>
              <TableCell>{r.member_name ?? "—"}</TableCell>
              <TableCell>{KIND[r.kind] ?? r.kind}</TableCell>
              <TableCell className="text-muted-foreground">{r.to_address ?? "—"}</TableCell>
              <TableCell className="min-w-[16rem] whitespace-normal">
                <Badge variant={STATUS[r.status]?.variant ?? "muted"}>{STATUS[r.status]?.label ?? r.status}</Badge>
                {r.error && <span className="ml-2 text-xs text-muted-foreground">{r.error}</span>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
