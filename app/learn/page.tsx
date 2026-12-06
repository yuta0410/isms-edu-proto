import Link from "next/link";
import { BookOpen, CheckCircle2, Clock, GraduationCap } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { listMyEnrollments, type MyEnrollment } from "@/lib/dal/learner";
import { requireLearner } from "@/lib/learner/session";
import { showManualFor } from "@/lib/manual/server";

import { learnerLogoutAction } from "./actions";
import { Mascot } from "@/components/mascot";

const STATUS: Record<MyEnrollment["status"], { label: string; variant: "muted" | "warning" | "success" }> = {
  not_started: { label: "未受講", variant: "muted" },
  in_progress: { label: "受講中", variant: "warning" },
  completed: { label: "修了", variant: "success" },
};

/** 受講者のホーム：受講すべき教材と完了した教材 */
export default async function LearnHomePage() {
  const ctx = await requireLearner();
  const rows = await listMyEnrollments(ctx);
  const todo = rows.filter((r) => r.status !== "completed");
  const done = rows.filter((r) => r.status === "completed");

  return (
    <div className="min-h-screen bg-background">
      <header className="flex items-center justify-between gap-4 border-b px-4 py-4 sm:px-6">
        <div className="flex items-center gap-2">
          <span className="flex size-10 items-center justify-center rounded-md bg-primary/10 text-primary">
            <GraduationCap className="size-5" />
          </span>
          <div>
            <h1 className="font-heading text-base font-semibold">{ctx.tenantName}</h1>
            <p className="text-xs text-muted-foreground">{ctx.name} 様の受講画面</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {showManualFor("learner") && (
            <Button asChild variant="ghost" size="sm">
              <Link href="/learn/manual" data-testid="learner-manual">
                <BookOpen className="size-4" />
                操作マニュアル
              </Link>
            </Button>
          )}
          <form action={learnerLogoutAction}>
            <Button type="submit" variant="ghost" size="sm" data-testid="learner-logout">
              ログアウト
            </Button>
          </form>
        </div>
      </header>

      <main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-6 sm:px-6 sm:py-10">
        <section className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <Mascot pose="reading" size="sm" />
            <h2 className="font-heading text-lg font-semibold">受講すべき教材（{todo.length} 件）</h2>
          </div>
          {todo.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
              {/* 配信された教材をすべて修了したとき／まだ何も配信されていないとき */}
              <Mascot pose={done.length > 0 ? "face-fun" : "face-thinking"} size="md" />
              <p>
                {done.length > 0 ? "配信された教材をすべて修了しました。" : ""}
                いま受講すべき教材はありません。新しい教材が配信されると、ここに表示されます。
              </p>
            </div>
          ) : (
            <ul className="divide-y border-y">
              {todo.map((r) => (
                <li key={r.delivery_id} className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-col gap-1">
                    <span className="font-medium">{r.title}</span>
                    <span className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
                      <Clock className="size-3" />約 {r.estimated_minutes} 分・受講期限 {r.due_on}
                    </span>
                  </div>
                  <Link href={`/learn/courses/${r.delivery_id}`}>
                    <Button className="h-12 w-full sm:h-9 sm:w-auto">
                      {r.status === "in_progress" ? "続きから受講する" : "受講を始める"}
                    </Button>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-4">
          <h2 className="font-heading text-lg font-semibold">完了した教材（{done.length} 件）</h2>
          {done.length === 0 ? (
            <p className="text-sm text-muted-foreground">まだありません。</p>
          ) : (
            <ul className="divide-y border-y">
              {done.map((r) => (
                <li key={r.delivery_id} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="flex items-center gap-2">
                    <CheckCircle2 className="size-4 text-success" />
                    {r.title}
                  </span>
                  <span className="text-xs text-muted-foreground">修了 {r.completed_at}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
