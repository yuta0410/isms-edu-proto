"use client";

import { useState, useTransition } from "react";
import {
  UserPlus,
  FileSpreadsheet,
  Search,
  Mail,
  Users,
  CheckCircle2,
  X,
} from "lucide-react";

import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { StatRow } from "@/components/stat-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { MEMBER_STATUS_META, type Member } from "@/constants/members";
import { setMemberActiveAction } from "@/app/admin/members/actions";
import { CsvImportDialog } from "@/components/admin/members/csv-import-dialog";
import { GroupsDialog } from "@/components/admin/members/groups-dialog";
import { LinkDialog } from "@/components/admin/members/link-dialog";
import { MemberDialog } from "@/components/admin/members/member-dialog";
import type { GroupInfo } from "@/lib/dal/members";
import { useTenantWorkspace } from "@/lib/workspace";
import { keepOrder, memberActiveNotice } from "@/lib/member-list";
import { cn } from "@/lib/utils";

/** 受講者管理の表示。データは app/admin/members/page.tsx が DAL（RLS つき）から渡す */
export function MembersView({ members, groups }: { members: Member[]; groups: GroupInfo[] }) {
  const ws = useTenantWorkspace();
  const groupNames = groups.map((g) => g.name);

  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string>("all");
  const [dialog, setDialog] = useState<"add" | "csv" | "groups" | null>(null);
  const [editing, setEditing] = useState<Member | null>(null);
  const [linkFor, setLinkFor] = useState<Member | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  // 一覧の並び。無効にした・有効に戻した行がその場に残るよう、最初に表示した順を保つ
  // （サーバーは無効の人を下に並べる。並べ直すのは通知の「並べ直す」を押したときだけ。新しく追加した人は末尾）
  const [order, setOrder] = useState<string[]>(() => members.map((m) => m.id));

  function toggleActive(m: Member) {
    const active = m.status === "inactive";
    if (!active && !confirm(`${m.name} さんを無効にしますか？（受講記録は残り、配信の対象から外れます）`)) return;
    setRowError(null);
    setNotice(null);
    startTransition(async () => {
      const r = await setMemberActiveAction(m.id, active);
      if (!r.ok) setRowError(r.error);
      else setNotice({ id: m.id, text: memberActiveNotice(m.name, active) });
    });
  }

  const ordered = keepOrder(members, order);

  const q = query.trim().toLowerCase();
  const filtered = ordered.filter(
    (m) =>
      (group === "all" || m.groups.includes(group)) &&
      (!q ||
        m.name.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q) ||
        m.department.toLowerCase().includes(q)),
  );

  const activeCount = members.filter((m) => m.status === "active").length;
  const invitedCount = members.filter((m) => m.status === "invited").length;

  return (
    <div className="min-h-screen">
      <header className="flex min-h-16 flex-wrap items-center justify-between gap-4 border-b bg-card px-6 py-4">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="font-heading text-base font-semibold">受講者管理</h1>
            <p className="text-xs text-muted-foreground">
              {`${ws.tenant.name} の社員名簿・所属グループ`}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() => setDialog("groups")}
          >
            <Users className="size-3.5" />
            グループの管理
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() => setDialog("csv")}
          >
            <FileSpreadsheet className="size-3.5" />
            CSVで一括登録
          </Button>
          <Button
            size="sm"
            className="gap-2"
            onClick={() => setDialog("add")}
          >
            <UserPlus className="size-3.5" />
            社員を追加
          </Button>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        {rowError && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {rowError}
          </p>
        )}
        {notice && (
          <div
            data-testid="member-notice"
            className="mb-4 flex items-center gap-4 rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm duration-200 animate-in fade-in"
          >
            <CheckCircle2 className="size-4 shrink-0 text-success" />
            <span role="status" aria-live="polite" className="flex-1">
              {notice.text}
            </span>
            <button
              type="button"
              onClick={() => {
                setOrder(members.map((m) => m.id));
                setNotice(null);
              }}
              className="text-xs text-primary underline-offset-2 hover:underline"
            >
              一覧を並べ直す
            </button>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-muted-foreground hover:text-foreground"
              aria-label="通知を閉じる"
            >
              <X className="size-4" />
            </button>
          </div>
        )}
        <StatRow
          items={[
            { label: "登録社員数", value: `${members.length} 名` },
            { label: "有効アカウント", value: `${activeCount} 名` },
            {
              label: "招待中（未アクセス）",
              value: `${invitedCount} 名`,
              tone: invitedCount > 0 ? "warning" : undefined,
            },
          ]}
        />

        <Card>
          <CardHeader>
            <CardTitle>社員一覧</CardTitle>
            <CardDescription>
              所属グループは配信時の対象グループと連動します。無効にした受講者は配信の対象から外れます（受講記録は残ります）。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative sm:w-72">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="氏名・メール・部署で検索"
                  aria-label="社員を検索"
                  className="pl-6"
                />
              </div>
              <div
                className="flex flex-wrap gap-2"
                role="group"
                aria-label="所属グループで絞り込み"
              >
                {["all", ...groupNames].map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGroup(g)}
                    aria-pressed={group === g}
                    className={cn(
                      "rounded-lg border px-4 py-1 text-xs transition-colors",
                      group === g
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-input text-muted-foreground hover:border-primary/40",
                    )}
                  >
                    {g === "all" ? "すべて" : g}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>氏名</TableHead>
                    <TableHead>メールアドレス</TableHead>
                    <TableHead>所属グループ</TableHead>
                    <TableHead>最終アクセス</TableHead>
                    <TableHead>ステータス</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((m) => {
                    const status = MEMBER_STATUS_META[m.status];
                    return (
                      <TableRow
                        key={m.id}
                        data-testid="member-row"
                        data-status={m.status}
                        className={cn(
                          m.status === "inactive" && "text-muted-foreground",
                          notice?.id === m.id && "bg-success/5",
                        )}
                      >
                        <TableCell>
                          <span className="flex flex-col">
                            <span className="font-medium">{m.name}</span>
                            <span className="text-xs text-muted-foreground">
                              {m.department}
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          <span className="flex items-center gap-2">
                            <Mail className="size-3.5 shrink-0" />
                            {m.email || "—"}
                          </span>
                        </TableCell>
                        <TableCell>
                          <span className="flex flex-wrap gap-1">
                            {m.groups.map((g) => (
                              <Badge
                                key={g}
                                variant={g === "全社員" ? "muted" : "info"}
                              >
                                {g}
                              </Badge>
                            ))}
                          </span>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {m.last_access ?? "—"}
                        </TableCell>
                        <TableCell>
                          <Badge variant={status.variant}>{status.label}</Badge>
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <Button size="sm" variant="ghost" onClick={() => setEditing(m)} disabled={pending}>
                            編集
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setLinkFor(m)}
                            disabled={pending || m.status === "inactive"}
                          >
                            受講リンク
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className={m.status === "inactive" ? undefined : "text-destructive"}
                            onClick={() => toggleActive(m)}
                            disabled={pending}
                          >
                            {m.status === "inactive" ? "有効に戻す" : "無効にする"}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {filtered.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="py-6 text-center text-muted-foreground"
                      >
                        条件に一致する社員がいません。
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>
      <MemberDialog
        open={dialog === "add" || editing !== null}
        member={editing}
        groups={groups}
        onClose={() => {
          setDialog(null);
          setEditing(null);
        }}
      />
      <LinkDialog member={linkFor} onClose={() => setLinkFor(null)} />
      <CsvImportDialog open={dialog === "csv"} onClose={() => setDialog(null)} />
      <GroupsDialog open={dialog === "groups"} groups={groups} onClose={() => setDialog(null)} />
    </div>
  );
}
