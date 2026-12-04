"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  CircleDashed,
  AlertTriangle,
} from "lucide-react";

import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import type { Enrollment } from "@/constants/enrollments";
import type { CompanyWeakness } from "@/constants/evidence";
import type { DeliverySummary } from "@/lib/dal/enrollments";
import type { CourseStatus } from "@/lib/types";

const STATUS_META: Record<
  CourseStatus,
  {
    label: string;
    variant: "success" | "warning" | "muted";
    icon: typeof CheckCircle2;
  }
> = {
  completed: { label: "完了", variant: "success", icon: CheckCircle2 },
  in_progress: { label: "受講中", variant: "warning", icon: Clock },
  not_started: { label: "未着手", variant: "muted", icon: CircleDashed },
};

/** 教材の一覧（slug と名前）。配信の集計から作る */
export type CourseOption = { id: string; title: string };

export function coursesOf(summaries: DeliverySummary[]): CourseOption[] {
  const map = new Map<string, string>();
  for (const s of summaries) if (!map.has(s.course_id)) map.set(s.course_id, s.title);
  return [...map].map(([id, title]) => ({ id, title }));
}

/** 配信の集計を足し合わせる（平均点は完了人数で重み付け） */
export function summarizeDeliveries(rows: DeliverySummary[]) {
  const total = rows.reduce((a, r) => a + r.total, 0);
  const completed = rows.reduce((a, r) => a + r.completed, 0);
  const scored = rows.filter((r) => r.avg_score !== null && r.completed > 0);
  const weight = scored.reduce((a, r) => a + r.completed, 0);
  const avgScore = weight
    ? Math.round(scored.reduce((a, r) => a + (r.avg_score ?? 0) * r.completed, 0) / weight)
    : null;
  return { total, completed, completionRate: total ? Math.round((completed / total) * 100) : 0, avgScore };
}

export function summarize(rows: Enrollment[]) {
  const total = rows.length;
  const completedRows = rows.filter((r) => r.status === "completed");
  const completed = completedRows.length;
  const completionRate = total ? Math.round((completed / total) * 100) : 0;
  const scored = completedRows.filter((r) => r.score_rate !== null);
  const avgScore = scored.length
    ? Math.round(
        scored.reduce((acc, r) => acc + (r.score_rate ?? 0), 0) / scored.length,
      )
    : null;
  return { total, completed, completionRate, avgScore };
}

/** ダッシュボードの区画。カードで囲まず、見出し＋説明＋中身だけにする */
export function DashboardSection({
  title,
  description,
  aside,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6">
      <div className="mb-2 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          {description && (
            <p className="text-xs text-muted-foreground">{description}</p>
          )}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** 教材ごとの受講状況（1教材1行）。配信の集計（すでに見てよい範囲に絞られたもの）から作る */
export function CourseSummaryCards({ summaries }: { summaries: DeliverySummary[] }) {
  return (
    <DashboardSection title="教材ごとの受講状況">
      <ul className="divide-y border-y">
        {coursesOf(summaries).map((course) => {
          const s = summarizeDeliveries(summaries.filter((r) => r.course_id === course.id));
          return (
            <li
              key={course.id}
              className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_12rem_6rem_5rem]"
            >
              <span className="truncate font-medium">{course.title}</span>
              <div className="col-span-2 h-1.5 overflow-hidden rounded-sm bg-muted sm:col-span-1">
                <div
                  className={cn(
                    "h-full rounded-sm transition-all",
                    s.completionRate === 100 ? "bg-success" : "bg-primary"
                  )}
                  style={{ width: `${s.completionRate}%` }}
                />
              </div>
              <span className="row-start-1 text-right tabular-nums sm:row-start-auto">
                {s.completionRate}%
                <span className="ml-1 text-xs text-muted-foreground">
                  {s.completed}/{s.total}
                </span>
              </span>
              <span className="hidden text-right text-muted-foreground tabular-nums sm:block">
                {s.avgScore !== null ? `${s.avgScore} 点` : "—"}
              </span>
            </li>
          );
        })}
      </ul>
    </DashboardSection>
  );
}

/**
 * Category meters for quiz incorrect rates. `renderAction` lets each mode
 * attach its own call-to-action to the weakest category (OEM: upsell
 * proposal / tenant: self-serve course delivery).
 */
export function WeaknessMeters({
  weakness,
  renderAction,
}: {
  weakness: CompanyWeakness;
  renderAction?: () => React.ReactNode;
}) {
  const weakestRate = Math.max(
    ...weakness.categories.map((c) => c.incorrect_rate),
  );
  return (
    <ul className="divide-y border-y">
      {weakness.categories.map((c) => {
        const isWeakest = c.incorrect_rate === weakestRate && c.incorrect_rate >= 25;
        return (
          <li
            key={c.category}
            className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_12rem_7rem_10rem]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate font-medium">{c.category}</span>
              {isWeakest ? (
                <Badge variant="destructive">
                  <AlertTriangle className="size-3" />
                  最弱点
                </Badge>
              ) : (
                c.incorrect_rate >= 25 && <Badge variant="warning">注意</Badge>
              )}
            </span>
            <div className="col-span-2 h-1.5 overflow-hidden rounded-sm bg-muted sm:col-span-1">
              <div
                className="h-full rounded-sm bg-primary transition-all"
                style={{ width: `${c.incorrect_rate}%` }}
              />
            </div>
            <span className="row-start-1 text-right tabular-nums sm:row-start-auto">
              不正解率 {c.incorrect_rate}%
            </span>
            <span className="hidden justify-end sm:flex">
              {isWeakest && renderAction?.()}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Enrollment status table with a course filter. */
export function EnrollmentTable({
  rows,
  courses,
  showCompany,
  description,
}: {
  rows: Enrollment[];
  courses: CourseOption[];
  showCompany: boolean;
  description: string;
}) {
  const courseTitle = (id: string) => courses.find((c) => c.id === id)?.title ?? id;
  const { tenantName } = useWorkspace();
  const [filter, setFilter] = useState<string>("all");
  const filtered = useMemo(
    () =>
      filter === "all" ? rows : rows.filter((r) => r.course_id === filter),
    [filter, rows],
  );
  const colSpan = showCompany ? 6 : 5;

  return (
    <DashboardSection title="受講ステータス一覧" description={description}>
      <div className="flex flex-col gap-2">
        <div className="overflow-x-auto">
          <Tabs value={filter} onValueChange={setFilter}>
            <TabsList>
              <TabsTrigger value="all">すべて</TabsTrigger>
              {courses.map((c) => (
                <TabsTrigger key={c.id} value={c.id}>
                  {c.title}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        <div className="overflow-x-auto border-y">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>社員名</TableHead>
                {showCompany && <TableHead>企業名</TableHead>}
                <TableHead>教材名</TableHead>
                <TableHead>進捗</TableHead>
                <TableHead>完了日時</TableHead>
                <TableHead className="text-right">テスト正解率</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((r) => {
                const meta = STATUS_META[r.status];
                const Icon = meta.icon;
                return (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">
                      {r.employee_name}
                    </TableCell>
                    {showCompany && (
                      <TableCell className="text-muted-foreground">
                        {tenantName(r.corp)}
                      </TableCell>
                    )}
                    <TableCell>{courseTitle(r.course_id)}</TableCell>
                    <TableCell>
                      <Badge variant={meta.variant}>
                        <Icon className="size-3" />
                        {meta.label}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {r.completed_at ?? "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.score_rate !== null ? (
                        <span
                          className={
                            "tabular-nums"
                          }
                        >
                          {r.score_rate}%
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
              {filtered.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={colSpan}
                    className="py-6 text-center text-muted-foreground"
                  >
                    該当する受講者がいません。
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    </DashboardSection>
  );
}

/**
 * 配信ごとの受講状況（OEM 用）。受講者個人は出さず、人数と平均点だけを示す
 * （OEM は RLS で受講者個人の行を見られない）。
 */
export function DeliverySummaryTable({
  rows,
  description,
}: {
  rows: DeliverySummary[];
  description: string;
}) {
  const { tenantName } = useWorkspace();
  return (
    <DashboardSection title="配信ごとの受講状況" description={description}>
      <div className="overflow-x-auto border-y">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>企業名</TableHead>
              <TableHead>教材名</TableHead>
              <TableHead>期限</TableHead>
              <TableHead>完了</TableHead>
              <TableHead className="text-right">平均点</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const rate = r.total ? Math.round((r.completed / r.total) * 100) : 0;
              return (
                <TableRow key={r.delivery_id}>
                  <TableCell className="font-medium">{tenantName(r.corp)}</TableCell>
                  <TableCell>{r.title}</TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">{r.due_on}</TableCell>
                  <TableCell className="tabular-nums">
                    {rate}%
                    <span className="ml-1 text-xs text-muted-foreground">
                      {r.completed}/{r.total} 名
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.avg_score !== null ? `${r.avg_score} 点` : "—"}
                  </TableCell>
                </TableRow>
              );
            })}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                  配信はまだありません。
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </DashboardSection>
  );
}
