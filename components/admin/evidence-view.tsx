"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Download, ExternalLink, FileCheck2, Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CourseApprovalRecord } from "@/lib/dal/courses";
import type { EvidenceListItem, EvidenceOptions } from "@/lib/dal/evidence";
import { EmptyState } from "@/components/empty-state";

/** ブラウザで PDF を保存させる */
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function fileName(res: Response, fallback: string): string {
  const cd = res.headers.get("Content-Disposition") ?? "";
  const m = /filename\*=UTF-8''([^;]+)/.exec(cd);
  return m ? decodeURIComponent(m[1]) : fallback;
}

const selectClass = "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm";

/**
 * 証跡（受講記録の証明・実施報告）の発行（T15）。期間・教材・グループで絞り込み、サーバーで PDF を作る。
 * 発行した PDF のハッシュ値を記録し、PDF の QR コードから開く検証ページで照合できる。
 */
export function EvidenceView({
  options,
  reports,
  defaults,
  approvals = [],
}: {
  options: EvidenceOptions;
  reports: EvidenceListItem[];
  defaults: { from: string; to: string };
  /** 標準教材の自社の承認の記録（0021。追記のみ） */
  approvals?: CourseApprovalRecord[];
}) {
  const router = useRouter();
  const [from, setFrom] = useState(defaults.from);
  const [to, setTo] = useState(defaults.to);
  const [courseId, setCourseId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function issue() {
    setBusy("issue");
    setError(null);
    try {
      const res = await fetch("/api/evidence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from, to, courseId: courseId || null, groupId: groupId || null }),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `発行できませんでした（${res.status}）`);
        return;
      }
      saveBlob(await res.blob(), fileName(res, "証跡.pdf"));
      router.refresh();
    } catch {
      setError("発行できませんでした。通信状況を確認して、もう一度お試しください");
    } finally {
      setBusy(null);
    }
  }

  async function download(r: EvidenceListItem) {
    setBusy(r.id);
    setError(null);
    try {
      const res = await fetch(`/api/evidence/${r.id}`);
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "ダウンロードできませんでした");
        return;
      }
      // 保存した PDF を期限付きの署名URL（5分）から直接ダウンロードする
      const { url } = (await res.json()) as { url: string };
      const a = document.createElement("a");
      a.href = url;
      a.rel = "noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      setError("ダウンロードできませんでした。通信状況を確認して、もう一度お試しください");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-6">
        <div>
          <h1 className="font-heading text-base font-semibold">証跡・記録</h1>
          <p className="text-xs text-muted-foreground">ISMS・Pマーク・SCS などの監査・審査に出す、教育の実施記録と受講完了の証明（PDF）</p>
        </div>
      </header>

      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-6">
        <section className="rounded-md border bg-card p-4">
          <h2 className="text-sm font-semibold">証跡 PDF を発行する</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            条件に合う配信の受講記録・教材の版と改訂履歴・案内とリマインドの送信履歴を、発行した時点の内容で PDF にします。発行した PDF のハッシュ値（SHA-256。ファイルの中身から計算する64桁の値）を記録し、PDF に載る QR コードの検証ページで、改変されていないか照合できます。
          </p>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              配信日（から）
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              配信日（まで）
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              教材
              <select className={selectClass} value={courseId} onChange={(e) => setCourseId(e.target.value)}>
                <option value="">すべての教材</option>
                {options.courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              グループ
              <select className={selectClass} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="">すべてのグループ</option>
                {options.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
            <p className="text-xs text-muted-foreground">グループは発行時点の所属で絞ります。発行した記録は消せません（審査の証跡として残します）。</p>
            <Button onClick={() => void issue()} disabled={!!busy || !from || !to} className="gap-2">
              {busy === "issue" ? <Loader2 className="size-4 animate-spin" /> : <FileCheck2 className="size-4" />}
              {busy === "issue" ? "作成しています…" : "証跡 PDF を発行"}
            </Button>
          </div>
          {error && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          )}
        </section>

        <section className="rounded-md border bg-card">
          <div className="flex items-center gap-2 border-b px-4 py-2 text-sm font-semibold">
            発行した証跡
            <span className="font-normal text-muted-foreground">{reports.length} 件</span>
          </div>
          {reports.length === 0 ? (
            <EmptyState className="px-4 py-6">まだ発行していません。</EmptyState>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">文書番号</TableHead>
                  <TableHead>発行日時</TableHead>
                  <TableHead>対象期間・条件</TableHead>
                  <TableHead className="text-right">修了／対象</TableHead>
                  <TableHead>発行者</TableHead>
                  <TableHead className="pr-4 text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {reports.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="pl-4 font-mono text-xs">{r.reportNo}</TableCell>
                    <TableCell className="tabular-nums">{r.issuedAt}</TableCell>
                    <TableCell className="whitespace-normal">
                      <span className="block">{r.periodLabel}</span>
                      <span className="block text-xs text-muted-foreground">{r.filterLabel}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.completed}／{r.targets} 名
                    </TableCell>
                    <TableCell>{r.issuedBy}</TableCell>
                    <TableCell className="pr-4">
                      <div className="flex items-center justify-end gap-1">
                        {r.hasPdf ? (
                          <>
                            <Button size="sm" variant="ghost" className="gap-1" disabled={!!busy} onClick={() => void download(r)}>
                              {busy === r.id ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                              PDF
                            </Button>
                            <a href={r.verifyUrl} target="_blank" rel="noreferrer">
                              <Button size="sm" variant="ghost" className="gap-1">
                                <ExternalLink className="size-3.5" />
                                検証ページ
                              </Button>
                            </a>
                          </>
                        ) : (
                          <Badge variant="muted">作成に失敗</Badge>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>

        <section className="rounded-md border bg-card" aria-label="標準教材の承認の記録">
          <div className="flex items-center gap-2 border-b px-4 py-2 text-sm font-semibold">
            標準教材の承認の記録
            <span className="font-normal text-muted-foreground">{approvals.length} 件</span>
          </div>
          <p className="px-4 pt-2 text-xs text-muted-foreground">
            運営が提供した標準教材を、自社で承認した記録です（追記のみで、変更・削除はできません）。証跡 PDF の「使用教材と改訂履歴」にも載ります。
          </p>
          {approvals.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">まだ承認した標準教材はありません。</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">教材</TableHead>
                  <TableHead>版</TableHead>
                  <TableHead>承認日時</TableHead>
                  <TableHead className="pr-4">承認者</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {approvals.map((a) => (
                  <TableRow key={`${a.courseTitle}-${a.versionNo}-${a.approvedAt}`}>
                    <TableCell className="pl-4 whitespace-normal">
                      <span className="block">{a.courseTitle}</span>
                      {a.note && <span className="block text-xs text-muted-foreground">{a.note}</span>}
                    </TableCell>
                    <TableCell className="tabular-nums">第{a.versionNo}版</TableCell>
                    <TableCell className="tabular-nums">{a.approvedAt}</TableCell>
                    <TableCell className="pr-4">{a.approvedBy}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      </div>
    </div>
  );
}
