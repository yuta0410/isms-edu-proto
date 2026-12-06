"use client";

import Link from "next/link";
import { BookOpen, FileCheck2, Send, Sparkles } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatRow } from "@/components/stat-row";
import type { Enrollment } from "@/constants/enrollments";
import type { DeliverySummary } from "@/lib/dal/enrollments";
import { QUIZ_CATEGORY_LABEL } from "@/lib/deck-rules";
import type { DueDelivery, TenantInsights } from "@/lib/insight-types";
import { useTenantWorkspace } from "@/lib/workspace";
import {
  CourseSummaryCards,
  DashboardSection,
  EnrollmentTable,
  WeaknessMeters,
  coursesOf,
  summarize,
} from "@/components/dashboard/shared";

/**
 * テナント（契約企業）向けホーム。自社データのみを受け取り、他社情報・
 * 企業選択・アップセル導線は一切持たない。
 */
export function TenantDashboard({
  rows,
  summaries,
  insights,
  aiUsage,
}: {
  rows: Enrollment[];
  summaries: DeliverySummary[];
  insights: TenantInsights;
  /** 今月の教材の生成回数と上限（料金は出さない） */
  aiUsage?: { used: number; limit: number | null; planName: string | null };
}) {
  const ws = useTenantWorkspace();
  const firstCourse = (category: string) =>
    insights.suggestions.find((x) => x.category === category)?.courses[0];
  const s = summarize(rows);
  const pending = rows.filter((r) => r.status !== "completed").length;

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-6">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="font-heading text-base font-semibold">ホーム</h1>
            <p className="text-xs text-muted-foreground">
              {ws.tenant.name} の教育実施状況
            </p>
            {aiUsage && (
              <p className="text-xs text-muted-foreground" data-testid="ai-usage">
                {/* 1つの文字列にする（React が式の間に区切りを入れないように） */}
                {`${
                  aiUsage.limit === null
                    ? `今月の教材の生成：${aiUsage.used} 回（上限なし）`
                    : `今月の教材の生成：${aiUsage.used} / ${aiUsage.limit} 回（残り ${Math.max(aiUsage.limit - aiUsage.used, 0)} 回）`
                }${aiUsage.planName ? `・ご契約のプラン：${aiUsage.planName}` : ""}`}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/admin/generate" className="hidden sm:block">
            <Button variant="outline" size="sm" className="gap-2">
              <Sparkles className="size-3.5" />
              教材をつくる
            </Button>
          </Link>
          <Link href="/admin/evidence" target="_blank">
            <Button size="sm" className="gap-2">
              <FileCheck2 className="size-3.5" />
              審査用 証跡PDF出力
            </Button>
          </Link>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        {/* 今月やること */}
        <StatRow
          items={[
            {
              label: "全体の受講完了率",
              value: `${s.completionRate}%`,
              sub: `${s.completed}/${s.total} 件`,
            },
            {
              label: "未完了の受講",
              value: `${pending} 件`,
              action:
                pending > 0 ? (
                  <Link href="/admin/distribution">
                    <Button variant="outline" size="sm" className="gap-2">
                      <Send className="size-3.5" />
                      リマインド
                    </Button>
                  </Link>
                ) : undefined,
            },
            {
              label: "平均点",
              value: s.avgScore !== null ? `${s.avgScore} 点` : "—",
            },
          ]}
        />

        <DashboardSection
          title="今月やること"
          description="期限が14日以内か、期限を過ぎていて、まだ終えていない受講者がいる配信です。"
        >
          <DueList due={insights.due} />
        </DashboardSection>

        <CourseSummaryCards summaries={summaries} />

        {/* 自社の理解度レポート（提案導線なし、自己解決型の導線のみ） */}
        <DashboardSection
          title="理解度レポート"
          description="確認テストのカテゴリ別の不正解率です（各受講の初回の回答）。不正解率が高い分野は、関係する標準教材を配信して底上げできます。"
        >
          <WeaknessMeters
            categories={insights.categories}
            renderAction={(c) => {
              const course = firstCourse(c.category);
              return course ? (
                <Link
                  href={`/admin/courses?deliver=${encodeURIComponent(course.slug)}`}
                >
                  <Button variant="outline" size="sm" className="gap-2">
                    <Send className="size-3.5" />
                    おすすめ教材を配信
                  </Button>
                </Link>
              ) : null;
            }}
          />
          {insights.suggestions.some((x) => x.courses.length > 0) && (
            <div className="mt-4">
              <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                弱点の分野に関係する標準教材
              </h3>
              <ul className="divide-y border-y">
                {insights.suggestions.flatMap((x) =>
                  x.courses.map((c) => (
                    <li
                      key={`${x.category}-${c.slug}`}
                      className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <BookOpen className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate font-medium">{c.title}</span>
                        {!c.supervised && (
                          <Badge variant="outline">監修前</Badge>
                        )}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {QUIZ_CATEGORY_LABEL[x.category]}（不正解率{" "}
                        {x.incorrectRate}%）の問題 {c.questions}問・約
                        {c.minutes}分・
                        {c.lastDeliveredOn
                          ? `前回の配信 ${c.lastDeliveredOn}`
                          : "未配信"}
                      </span>
                      <Link
                        href={c.approved === false ? "/admin/courses" : `/admin/courses?deliver=${encodeURIComponent(c.slug)}`}
                      >
                        <Button variant="ghost" size="sm" className="gap-1">
                          <Send className="size-3.5" />
                          {c.approved === false ? "中身を見て承認" : "配信設定"}
                        </Button>
                      </Link>
                    </li>
                  )),
                )}
              </ul>
            </div>
          )}
        </DashboardSection>

        <EnrollmentTable
          rows={rows}
          courses={coursesOf(summaries)}
          showCompany={false}
          description="自社社員の受講状況を教材ごとに確認できます。"
        />
      </div>
    </div>
  );
}

function DueList({ due }: { due: DueDelivery[] }) {
  if (due.length === 0)
    return (
      <p className="border-y py-4 text-sm text-muted-foreground">
        期限が近い配信はありません。
      </p>
    );
  return (
    <ul className="divide-y border-y">
      {due.map((d) => (
        <li
          key={d.deliveryId}
          className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm"
        >
          <span className="min-w-0 flex-1 truncate font-medium">{d.title}</span>
          <span className="tabular-nums text-muted-foreground">
            期限 {d.dueOn}
          </span>
          {d.daysLeft < 0 ? (
            <Badge variant="destructive">期限切れ {-d.daysLeft}日</Badge>
          ) : (
            <Badge variant={d.daysLeft <= 3 ? "warning" : "outline"}>
              {d.daysLeft === 0 ? "今日まで" : `あと${d.daysLeft}日`}
            </Badge>
          )}
          <span className="tabular-nums">
            未完了 {d.pending}名
            <span className="ml-1 text-xs text-muted-foreground">
              （{d.completed}/{d.total} 完了）
            </span>
          </span>
          <Link href="/admin/distribution">
            <Button variant="outline" size="sm" className="gap-2">
              <Send className="size-3.5" />
              リマインド
            </Button>
          </Link>
        </li>
      ))}
    </ul>
  );
}
