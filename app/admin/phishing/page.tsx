import Link from "next/link";
import { MailWarning, Plus } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { PhishingHeader, PhishingNotice } from "@/components/admin/phishing/notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireDalContext, formatJst } from "@/lib/dal/context";
import { listCampaigns, phishingByTenant } from "@/lib/dal/phishing";
import { getMyPlanUsage, planDenied } from "@/lib/dal/plans";
import { difficultyLabel, rate } from "@/lib/phishing/content";

const pct = (n: number | null) => (n === null ? "—" : `${n}%`);

export default async function PhishingPage() {
  const ctx = await requireDalContext();

  // OEM：会社ごとの集計だけ（受講者個人は見えない）
  if (ctx.isOem) {
    const rows = await phishingByTenant(ctx);
    return (
      <div className="min-h-screen">
        <PhishingHeader title="標的型メール訓練" description="会社ごとの集計（受講者一人ひとりの結果は、各社の管理者だけが見られます）" />
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6">
          <p className="text-xs text-muted-foreground">送った人数が5人未満の会社は、個人が分からないよう数を出しません。</p>
          {rows.length === 0 ? (
            <EmptyState>まだ契約企業がありません。</EmptyState>
          ) : (
            <div className="overflow-x-auto rounded-md border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>企業</TableHead>
                    <TableHead className="text-right">訓練</TableHead>
                    <TableHead className="text-right">送信</TableHead>
                    <TableHead className="text-right">開いた（率）</TableHead>
                    <TableHead className="text-right">報告（率）</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.tenantId}>
                      <TableCell className="font-medium">{r.tenantName}</TableCell>
                      <TableCell className="text-right">{r.campaigns}</TableCell>
                      <TableCell className="text-right">{r.sent ?? "—"}</TableCell>
                      <TableCell className="text-right">{r.clicked === null ? "—" : `${r.clicked}（${pct(rate(r.clicked, r.sent ?? 0))}）`}</TableCell>
                      <TableCell className="text-right">{r.reported === null ? "—" : `${r.reported}（${pct(rate(r.reported, r.sent ?? 0))}）`}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </div>
    );
  }

  const [plan, campaigns] = await Promise.all([getMyPlanUsage(ctx), listCampaigns(ctx)]);
  const denied = planDenied(plan, "phishing_training", "標的型メール訓練");
  return (
    <div className="min-h-screen">
      <PhishingHeader title="標的型メール訓練" description="自社の受講者に訓練メールを送り、開いた・報告したを記録します">
        {!denied && (
          <Link href="/admin/phishing/new">
            <Button className="gap-1">
              <Plus className="size-4" />
              新しい訓練を作る
            </Button>
          </Link>
        )}
      </PhishingHeader>
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6">
        <PhishingNotice />
        <p className="text-sm text-muted-foreground">
          訓練メールは、自社に登録した受講者だけに送れます。リンクを開いた人には、ID やパスワードなどを入力させず、すぐに「これは訓練メールでした」という学習ページ（見分けるポイントと対処法）を表示します。
        </p>
        {denied ? (
          <p role="alert" className="rounded-md border px-4 py-3 text-sm">{denied}</p>
        ) : campaigns.length === 0 ? (
          <EmptyState className="border-y py-4">まだ訓練はありません。「新しい訓練を作る」から始めてください。</EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-md border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>訓練</TableHead>
                  <TableHead>状態</TableHead>
                  <TableHead className="text-right">送信数</TableHead>
                  <TableHead className="text-right">開いた（率）</TableHead>
                  <TableHead className="text-right">報告（率）</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {campaigns.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <Link href={`/admin/phishing/${c.id}`} className="flex items-center gap-2 font-medium hover:underline">
                        <MailWarning className="size-4 shrink-0 text-muted-foreground" />
                        {c.title}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        {c.theme}・{difficultyLabel(c.difficulty)}
                      </span>
                    </TableCell>
                    <TableCell>
                      {c.status === "sent" ? (
                        <span className="flex flex-col gap-1">
                          <Badge variant="success">送信済み</Badge>
                          <span className="text-xs text-muted-foreground">{formatJst(c.sentAt)}</span>
                        </span>
                      ) : (
                        <Badge variant="muted">下書き</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">{c.status === "sent" ? c.sent : "—"}</TableCell>
                    <TableCell className="text-right">{c.status === "sent" ? `${c.clicked}（${pct(rate(c.clicked, c.sent))}）` : "—"}</TableCell>
                    <TableCell className="text-right">{c.status === "sent" ? `${c.reported}（${pct(rate(c.reported, c.sent))}）` : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );
}
