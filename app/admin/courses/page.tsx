"use client";

import { useState } from "react";
import Link from "next/link";
import { Send, Sparkles } from "lucide-react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DistributionModal } from "@/components/distribution-modal";
import { STOCK_COURSES, type StockCourse } from "@/constants/course-stock";
import { tenantName } from "@/constants/tenants";
import { useWorkspace } from "@/lib/workspace";

export default function CoursesPage() {
  const { isOem, tenantId } = useWorkspace();
  const [distCourse, setDistCourse] = useState<StockCourse | null>(null);

  // Tenant mode: standard courses + courses tailored to our own policy only.
  // Other tenants' policy-applied courses are never handed to the view.
  const courses = isOem
    ? STOCK_COURSES
    : STOCK_COURSES.filter(
        (c) => c.policy_tenant_id === null || c.policy_tenant_id === tenantId
      );

  function policyLabel(c: StockCourse): string {
    if (c.policy_tenant_id === null) return "IPA標準基準";
    return isOem
      ? `${tenantName(c.policy_tenant_id)} 規定適用済み`
      : "自社規定適用済み";
  }

  return (
    <div className="min-h-screen">
      {/* Top bar */}
      <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-6">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="font-heading text-base font-semibold">
              {isOem ? "監修教材ライブラリ" : "教材ライブラリ"}
            </h1>
            <p className="text-xs text-muted-foreground">
              {isOem
                ? "全契約企業向け教材の資産管理・再配信"
                : "自社で利用できる教材の一覧・配信"}
            </p>
          </div>
        </div>
        <Link href="/admin/generate">
          <Button size="sm" className="gap-2">
            <Sparkles className="size-3.5" />
            {isOem ? "新しい教材を生成" : "教材をつくる"}
          </Button>
        </Link>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        <section className="rounded-md border bg-card">
          <div className="flex items-center gap-2 border-b px-4 py-2 text-sm font-semibold">
            {isOem ? "ストック教材" : "利用可能な教材"}
            <span className="font-normal text-muted-foreground">
              {courses.length} 件
            </span>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">教材名</TableHead>
                <TableHead>基準</TableHead>
                <TableHead className="text-right">所要時間</TableHead>
                <TableHead className="text-right">スライド</TableHead>
                <TableHead>{isOem ? "配信先企業" : "配信状況"}</TableHead>
                <TableHead className="pr-4 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {courses.map((course) => (
                <TableRow key={course.id}>
                  <TableCell className="pl-4 font-medium">
                    {course.title}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {policyLabel(course)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {course.estimated_minutes} 分
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {course.slide_count} 枚
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {!isOem ? (
                      course.distributed_to.includes(tenantId) ? (
                        <Badge variant="success">配信中</Badge>
                      ) : (
                        <span className="text-muted-foreground">未配信</span>
                      )
                    ) : course.distributed_to.length > 0 ? (
                      course.distributed_to.map((c) => tenantName(c)).join("、")
                    ) : (
                      <span className="text-muted-foreground">未配信</span>
                    )}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDistCourse(course)}
                      className="gap-2"
                    >
                      <Send className="size-3.5" />
                      配信設定
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      </div>

      {/* 配信設定モーダル（選択した教材のコンテキストを保持） */}
      <DistributionModal
        open={distCourse !== null}
        onOpenChange={(open) => {
          if (!open) setDistCourse(null);
        }}
        courseTitle={distCourse?.title ?? ""}
      />
    </div>
  );
}
