"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen } from "lucide-react";

import { setReportedAction } from "@/app/admin/phishing/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatJst } from "@/lib/format-jst";
import { rate } from "@/lib/phishing/content";

export interface ResultRow {
  id: string;
  name: string;
  department: string | null;
  sendStatus: "pending" | "sent" | "failed";
  sendError: string | null;
  clickedAt: string | null;
  clickCount: number;
  reportLinkAt: string | null;
  reportedAt: string | null;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-md border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-heading text-2xl font-semibold">{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

const pct = (n: number | null) => (n === null ? "—" : `${n}%`);

/** 送った訓練の結果：集計と、受講者ごとの一覧（報告済みの記録・取り消し） */
export function CampaignResults({ campaignId, rows, canEdit }: { campaignId: string; rows: ResultRow[]; canEdit: boolean }) {
  const router = useRouter();
  const [items, setItems] = useState(rows);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const sent = items.filter((r) => r.sendStatus === "sent");
  const clicked = sent.filter((r) => r.clickedAt);
  const reported = sent.filter((r) => r.reportedAt || r.reportLinkAt);
  const failed = items.filter((r) => r.sendStatus === "failed");

  const mark = (row: ResultRow, value: boolean) =>
    start(async () => {
      setError(null);
      const r = await setReportedAction(campaignId, row.id, value);
      if (!r.ok) return setError(r.error);
      setItems((p) => p.map((x) => (x.id === row.id ? { ...x, reportedAt: r.reportedAt ? formatJst(new Date(r.reportedAt)) : null } : x)));
      router.refresh();
    });

  return (
    <section className="flex flex-col gap-4" aria-label="結果">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat label="送信数" value={String(sent.length)} sub={failed.length ? `送れなかった ${failed.length}` : undefined} />
        <Stat label="開いた（リンクのクリック）" value={String(clicked.length)} />
        <Stat label="クリック率" value={pct(rate(clicked.length, sent.length))} />
        <Stat label="報告" value={String(reported.length)} />
        <Stat label="報告率" value={pct(rate(reported.length, sent.length))} />
      </div>
      <p className="text-xs text-muted-foreground">
        報告は、メールの報告用リンクを押した人と、管理者が「報告済み」にした人を合わせて数えます。社内の窓口に報告してきた人は、下の一覧で「報告済みにする」を押してください。
      </p>

      {clicked.length > 0 && (
        <div className="flex flex-col gap-2 rounded-md border p-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <span>リンクを開いた {clicked.length} 人に、関連する教材（標的型攻撃メールなど）を配信できます。グループを作ってから「配信と進捗」で配信してください。</span>
          <span className="flex gap-2">
            <Link href="/admin/courses"><Button variant="outline" size="sm" className="gap-1"><BookOpen className="size-3.5" />教材ライブラリ</Button></Link>
            <Link href="/admin/distribution"><Button size="sm">配信と進捗へ</Button></Link>
          </span>
        </div>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="overflow-x-auto rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>受講者</TableHead>
              <TableHead>送信</TableHead>
              <TableHead>リンクを開いた</TableHead>
              <TableHead>報告</TableHead>
              <TableHead className="text-right">報告の記録</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((r) => (
              <TableRow key={r.id}>
                <TableCell>
                  <span className="font-medium">{r.name}</span>
                  {r.department && <span className="block text-xs text-muted-foreground">{r.department}</span>}
                </TableCell>
                <TableCell>
                  {r.sendStatus === "sent" ? <Badge variant="success">送信済み</Badge> : <Badge variant="destructive" title={r.sendError ?? undefined}>送れなかった</Badge>}
                </TableCell>
                <TableCell className="text-sm">
                  {r.clickedAt ? `開いた（${r.clickedAt}${r.clickCount > 1 ? `・${r.clickCount}回` : ""}）` : <span className="text-muted-foreground">開いていない</span>}
                </TableCell>
                <TableCell className="text-sm">
                  {r.reportLinkAt && <span className="block">報告用リンク（{r.reportLinkAt}）</span>}
                  {r.reportedAt && <span className="block">報告済み（{r.reportedAt}）</span>}
                  {!r.reportLinkAt && !r.reportedAt && <span className="text-muted-foreground">なし</span>}
                </TableCell>
                <TableCell className="text-right">
                  {r.sendStatus === "sent" && canEdit && (
                    <Button size="sm" variant={r.reportedAt ? "ghost" : "outline"} disabled={pending} onClick={() => mark(r, !r.reportedAt)}>
                      {r.reportedAt ? "報告済みを取り消す" : "報告済みにする"}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
