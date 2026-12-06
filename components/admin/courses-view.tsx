"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BadgeCheck, CheckCircle2, Clapperboard, Eye, FileDown, Loader2, Pencil, Printer, Send, Share2, Sparkles, Trash2, Undo2, Wand2 } from "lucide-react";

import { approveProvidedAction, approveVersionAction, discardDraftAction, getVersionAction, setStandardProvidedAction } from "@/app/admin/courses/actions";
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
import { CourseVideoDialog } from "@/components/admin/course-video-dialog";
import type { CourseRow } from "@/lib/dal/courses";
import { downloadPptx } from "@/lib/export/pptx";
import { useWorkspace } from "@/lib/workspace";

type BadgeInfo = { label: string; variant: "success" | "warning" | "info" | "muted" };

/** 教材の状態の表示（T14・0021） */
function stateBadge(c: CourseRow, isOem: boolean): BadgeInfo {
  if (c.scope === "standard") {
    // 提供前の下書きは、運営（OEM の管理者）にだけ見える
    if (!c.current) return { label: "下書き（未提供）", variant: "muted" };
    if (isOem) return c.provided ? { label: `提供中 第${c.current.versionNo}版`, variant: "success" } : { label: "提供を取り消し済み", variant: "muted" };
    if (c.approval?.versionId === c.current.versionId) return { label: `承認済み 第${c.current.versionNo}版`, variant: "success" };
    if (c.approval) return { label: `第${c.approval.versionNo}版を承認済み（第${c.current.versionNo}版は未承認）`, variant: "warning" };
    return { label: "未承認（運営提供）", variant: "warning" };
  }
  if (!c.current) return { label: "下書き（未承認）", variant: "muted" };
  return { label: `承認済み 第${c.current.versionNo}版`, variant: "success" };
}

/** 標準教材の監修の印（運営が付ける） */
function supervisionBadge(c: CourseRow): BadgeInfo | null {
  if (c.scope !== "standard" || !c.current) return null;
  return c.current.supervision === "supervised" ? { label: "監修済み", variant: "info" } : { label: "監修前", variant: "muted" };
}

/**
 * 教材ライブラリ。データは app/admin/courses/page.tsx が DAL（RLS つき）から渡す。
 * 自社の教材：下書き → 承認で配信できる。改訂は新しい版の下書きを作り、承認すると切り替わる（旧版の記録は残る）。
 * 標準教材：運営が提供した教材が「未承認（運営提供）」で並ぶ。中身を確かめて「承認」すると、その会社で配信できる（会社ごと・記録に残る）。
 * 承認しなくても「自社規定を差し込む」で自社版を作れる。運営（OEM）は教材スタジオの下書きを「各社に提供」・提供の取り消しをする。
 */
export function CoursesView({
  courses,
  initialDeliver = null,
  videoVersionIds = [],
  renderingVersionIds = [],
}: {
  courses: CourseRow[];
  initialDeliver?: string | null;
  /** 書き出した動画のある版（V08） */
  videoVersionIds?: string[];
  /** 動画の書き出しが進んでいる版 */
  renderingVersionIds?: string[];
}) {
  const { isOem, tenantId, tenantName } = useWorkspace();
  const router = useRouter();
  const [distCourse, setDistCourse] = useState<CourseRow | null>(() =>
    isOem || !initialDeliver ? null : (courses.find((c) => c.slug === initialDeliver && c.deliverable) ?? null),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [videoFor, setVideoFor] = useState<{ title: string; versionId: string } | null>(null);
  const withVideo = new Set(videoVersionIds);
  const rendering = new Set(renderingVersionIds);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function scopeLabel(c: CourseRow): string {
    if (c.scope === "standard") return "標準教材（IPA などの公開資料）";
    if (c.scope === "partner") return "監修教材";
    const own = isOem ? `${tenantName(c.tenantSlug ?? "")} 自社版` : "自社版";
    return c.sourceTitle ? `${own}（元：${c.sourceTitle}）` : own;
  }

  async function approve(c: CourseRow) {
    if (!c.draft) return;
    const msg = isOem
      ? `「${c.title}」第${c.draft.versionNo}版を各社に提供しますか？提供すると、すべての契約企業の教材ライブラリに「未承認（運営提供）」として並び、各社の管理者が承認すると配信できるようになります。この版の内容は変更できなくなります。`
      : `「${c.title}」第${c.draft.versionNo}版を承認しますか？承認すると配信できるようになり、この版の内容は変更できなくなります。`;
    if (!confirm(msg)) return;
    setBusy(`approve-${c.courseId}`);
    setError(null);
    setNotice(null);
    const res = await approveVersionAction(c.draft.versionId);
    setBusy(null);
    if (!res.ok) setError(res.error ?? (isOem ? "提供できませんでした" : "承認できませんでした"));
    // 「動画」「スライドと動画」で作った版は、承認と同時に動画の書き出しを依頼する
    else if (res.render?.ok) setNotice(`「${c.title}」の動画の書き出しを依頼しました${isOem ? "（全社共通の動画）" : ""}。終わるとメールでお知らせします。`);
    else if (res.render) setError(`${isOem ? "提供" : "承認"}しました。動画の書き出しは依頼できませんでした：${res.render.error ?? "不明なエラー"}（「動画」からもう一度依頼できます）`);
    router.refresh();
  }

  /** 会社の管理者：運営提供の標準教材を承認する（会社ごと） */
  async function approveProvided(c: CourseRow) {
    if (!c.current) return;
    const msg = `「${c.title}」第${c.current.versionNo}版を自社で承認しますか？\n承認すると、この会社で配信できるようになります。承認した人と日時は記録に残り、証跡にも載ります（取り消しはできません）。\n中身（スライド・確認テスト・出典）は「中身を見る」で確かめられます。`;
    if (!confirm(msg)) return;
    setBusy(`adopt-${c.courseId}`);
    setError(null);
    setNotice(null);
    const res = await approveProvidedAction(c.current.versionId);
    setBusy(null);
    if (!res.ok) setError(res.error ?? "承認できませんでした");
    else setNotice(`「${c.title}」を承認しました（${res.approvedAt ?? ""}）。「配信設定」から配信できます。`);
    router.refresh();
  }

  /** 運営：提供の取り消し・もう一度提供 */
  async function toggleProvided(c: CourseRow) {
    const msg = c.provided
      ? `「${c.title}」の提供を取り消しますか？まだ承認していない会社の教材ライブラリから下がります。すでに承認した会社（${c.approvedTenants}社）には残り、配信や受講の記録もそのままです。`
      : `「${c.title}」をもう一度各社に提供しますか？すべての契約企業の教材ライブラリに並びます。`;
    if (!confirm(msg)) return;
    setBusy(`provide-${c.courseId}`);
    setError(null);
    const res = await setStandardProvidedAction(c.courseId, !c.provided);
    setBusy(null);
    if (!res.ok) setError(res.error ?? "変更できませんでした");
    else setNotice(c.provided ? `「${c.title}」の提供を取り消しました` : `「${c.title}」をもう一度提供しました`);
    router.refresh();
  }

  async function discard(c: CourseRow) {
    if (!c.draft) return;
    if (!confirm(c.current ? `第${c.draft.versionNo}版の下書きを捨てますか？（承認済みの第${c.current.versionNo}版はそのまま残ります）` : `「${c.title}」の下書きを捨てますか？`)) return;
    setBusy(`discard-${c.courseId}`);
    const { ok } = await discardDraftAction(c.draft.versionId);
    setBusy(null);
    if (!ok) setError("下書きを捨てられませんでした（編集の権限がない可能性があります）");
    router.refresh();
  }

  async function exportPptx(c: CourseRow, versionId: string) {
    setBusy(`pptx-${c.courseId}`);
    setError(null);
    try {
      const v = await getVersionAction(versionId);
      if (!v) throw new Error("not found");
      const b = c.scope === "standard" ? (supervisionBadge(c) ?? stateBadge(c, isOem)) : stateBadge(c, isOem);
      await downloadPptx(v.deck, {
        companyName: isOem ? null : tenantName(tenantId),
        versionLabel: `第${v.versionNo}版`,
        statusLabel: v.status === "draft" ? "下書き（未承認）" : c.scope === "standard" ? b.label : null,
        fileName: `${c.title}_第${v.versionNo}版`,
      });
    } catch {
      setError("PPTX を書き出せませんでした");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-6">
        <div>
          <h1 className="font-heading text-base font-semibold">{isOem ? "監修教材ライブラリ" : "教材ライブラリ"}</h1>
          <p className="text-xs text-muted-foreground">
            {isOem ? "全契約企業向け教材の資産管理" : "自社で利用できる教材の一覧・承認・配信"}
          </p>
        </div>
        <Link href="/admin/generate">
          <Button size="sm" className="gap-2">
            <Sparkles className="size-3.5" />
            {isOem ? "新しい教材を生成" : "教材をつくる"}
          </Button>
        </Link>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
          {isOem
            ? "教材スタジオで作った教材は「下書き（未提供）」として入り、各社からは見えません。編集して「各社に提供」すると、すべての契約企業の教材ライブラリに「未承認（運営提供）」として並び、各社の管理者が中身を確かめて承認すると、その会社で配信できます（承認は会社ごと）。提供を取り消すと、まだ承認していない会社の一覧から下がります（承認した会社には残ります。提供した版は消せません）。"
            : "自社の教材は「承認」すると配信できるようになります。改訂すると新しい版の下書きができ、承認すると切り替わります（前の版の受講記録はそのまま残ります）。標準教材は運営が提供する教材です。「中身を見る」でスライド・確認テスト・出典を確かめ、「承認」すると自社で配信できます（承認した人と日時は記録に残り、証跡にも載ります）。運営が新しい版を提供したときは、もう一度承認すると新しい版を配信できます。承認しなくても「自社規定を差し込む」で、自社のルールを入れた自社版を作れます。「監修前」は監修者の監修がまだの教材、「監修済み」は監修を受けた教材です。"}
        </p>
        {error && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="mb-2 text-sm text-muted-foreground">
            {notice}
          </p>
        )}
        <section className="rounded-md border bg-card">
          <div className="flex items-center gap-2 border-b px-4 py-2 text-sm font-semibold">
            {isOem ? "ストック教材" : "利用可能な教材"}
            <span className="font-normal text-muted-foreground">{courses.length} 件</span>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">教材名</TableHead>
                <TableHead>状態</TableHead>
                <TableHead className="text-right">所要時間</TableHead>
                <TableHead className="text-right">スライド</TableHead>
                <TableHead>{isOem ? "配信先企業" : "配信状況"}</TableHead>
                <TableHead className="pr-4 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {courses.map((c) => {
                const badge = stateBadge(c, isOem);
                const sup = supervisionBadge(c);
                // 会社の管理者が承認できる：運営提供の標準教材で、今の版をまだ承認していない
                const canAdopt = !isOem && c.scope === "standard" && !!c.current && c.provided && c.approval?.versionId !== c.current.versionId;
                const exportVersion = c.current?.versionId ?? c.draft?.versionId ?? null;
                // 会社の管理者は自社の教材、運営（OEM）は標準教材を編集・承認・下書きの削除ができる
                const editable = isOem ? c.scope === "standard" : c.scope === "tenant";
                return (
                  <TableRow key={c.courseId}>
                    <TableCell className="pl-4">
                      <span className="block font-medium">{c.title}</span>
                      <span className="block text-xs text-muted-foreground">{scopeLabel(c)}</span>
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                      {sup && (
                        <Badge variant={sup.variant} className="ml-1">
                          {sup.label}
                        </Badge>
                      )}
                      {!isOem && c.scope === "standard" && c.approval && (
                        <span className="mt-1 block text-xs text-muted-foreground">
                          承認：{c.approval.approvedAt}・{c.approval.approvedBy}
                        </span>
                      )}
                      {isOem && c.scope === "standard" && c.current && (
                        <span className="mt-1 block text-xs text-muted-foreground">承認した会社：{c.approvedTenants} 社</span>
                      )}
                      {c.current && withVideo.has(c.current.versionId) ? (
                        <Badge variant="info" className="ml-1">
                          動画あり
                        </Badge>
                      ) : (
                        c.current &&
                        c.videoVersionNo !== null &&
                        c.videoVersionNo < c.current.versionNo && (
                          <Badge variant="warning" className="ml-1" title="新しい版が承認されたため、動画は古い版の内容です">
                            {`動画は第${c.videoVersionNo}版（内容が古い）`}
                          </Badge>
                        )
                      )}
                      {c.current && rendering.has(c.current.versionId) && (
                        <Badge variant="muted" className="ml-1">
                          動画を書き出し中
                        </Badge>
                      )}
                      {editable && c.current && c.draft && (
                        <span className="mt-1 block text-xs text-warning">第{c.draft.versionNo}版の下書きあり</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.estimatedMinutes} 分</TableCell>
                    <TableCell className="text-right tabular-nums">{c.slideCount} 枚</TableCell>
                    <TableCell className="whitespace-normal">
                      {!isOem ? (
                        c.distributedTo.includes(tenantId) ? <Badge variant="success">配信中</Badge> : <span className="text-muted-foreground">未配信</span>
                      ) : c.distributedTo.length > 0 ? (
                        c.distributedTo.map((t) => tenantName(t)).join("、")
                      ) : (
                        <span className="text-muted-foreground">未配信</span>
                      )}
                    </TableCell>
                    <TableCell className="pr-4">
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        {editable && c.draft && (
                          <>
                            <Link href={`/admin/generate?version=${c.draft.versionId}`}>
                              <Button size="sm" variant="ghost" className="gap-1">
                                <Pencil className="size-3.5" />
                                編集
                              </Button>
                            </Link>
                            <Button size="sm" className="gap-1" disabled={!!busy} onClick={() => void approve(c)}>
                              {busy === `approve-${c.courseId}` ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : isOem ? (
                                <Share2 className="size-3.5" />
                              ) : (
                                <CheckCircle2 className="size-3.5" />
                              )}
                              {isOem ? "各社に提供" : "承認"}
                            </Button>
                            <Button size="sm" variant="ghost" className="text-destructive" disabled={!!busy} onClick={() => void discard(c)} aria-label="下書きを捨てる">
                              <Trash2 className="size-3.5" />
                            </Button>
                          </>
                        )}
                        {editable && c.current && !c.draft && (
                          <Link href={`/admin/generate?version=${c.current.versionId}`}>
                            <Button size="sm" variant="ghost" className="gap-1">
                              <Pencil className="size-3.5" />
                              改訂
                            </Button>
                          </Link>
                        )}
                        {isOem && c.scope === "standard" && c.current && (
                          <Button size="sm" variant="ghost" className="gap-1" disabled={!!busy} onClick={() => void toggleProvided(c)}>
                            {busy === `provide-${c.courseId}` ? <Loader2 className="size-3.5 animate-spin" /> : c.provided ? <Undo2 className="size-3.5" /> : <Share2 className="size-3.5" />}
                            {c.provided ? "提供を取り消す" : "もう一度提供する"}
                          </Button>
                        )}
                        {!isOem && c.scope === "standard" && c.current && (
                          <a href={`/print/courses/${c.current.versionId}`} target="_blank" rel="noreferrer">
                            <Button size="sm" variant="ghost" className="gap-1">
                              <Eye className="size-3.5" />
                              中身を見る
                            </Button>
                          </a>
                        )}
                        {canAdopt && (
                          <Button size="sm" className="gap-1" disabled={!!busy} onClick={() => void approveProvided(c)}>
                            {busy === `adopt-${c.courseId}` ? <Loader2 className="size-3.5 animate-spin" /> : <BadgeCheck className="size-3.5" />}
                            承認
                          </Button>
                        )}
                        {!isOem && c.scope !== "tenant" && c.current && (
                          <Link href={`/admin/generate?base=${c.current.versionId}`}>
                            <Button size="sm" variant="ghost" className="gap-1">
                              <Wand2 className="size-3.5" />
                              自社規定を差し込む
                            </Button>
                          </Link>
                        )}
                        {!isOem && c.current && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setDistCourse(c)}
                            className="gap-1"
                            disabled={!c.deliverable}
                            title={c.deliverable ? undefined : "自社で承認すると配信できます"}
                          >
                            <Send className="size-3.5" />
                            配信設定
                          </Button>
                        )}
                        {exportVersion && (
                          <>
                            <Button size="sm" variant="ghost" className="gap-1" onClick={() => setVideoFor({ title: c.title, versionId: exportVersion })}>
                              <Clapperboard className="size-3.5" />
                              動画
                            </Button>
                            <Button size="sm" variant="ghost" className="gap-1" disabled={!!busy} onClick={() => void exportPptx(c, exportVersion)}>
                              {busy === `pptx-${c.courseId}` ? <Loader2 className="size-3.5 animate-spin" /> : <FileDown className="size-3.5" />}
                              PPTX
                            </Button>
                            <a href={`/print/courses/${exportVersion}`} target="_blank" rel="noreferrer">
                              <Button size="sm" variant="ghost" className="gap-1">
                                <Printer className="size-3.5" />
                                PDF
                              </Button>
                            </a>
                          </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </section>
      </div>

      <CourseVideoDialog
        open={videoFor !== null}
        onOpenChange={(open) => {
          if (!open) setVideoFor(null);
        }}
        title={videoFor?.title ?? ""}
        versionId={videoFor?.versionId ?? null}
      />

      <DistributionModal
        open={distCourse !== null}
        onOpenChange={(open) => {
          if (!open) setDistCourse(null);
        }}
        courseTitle={distCourse ? `${distCourse.title}${distCourse.scope === "standard" && distCourse.current?.supervision !== "supervised" ? "（監修前）" : ""}` : ""}
        courseSlug={distCourse?.slug ?? null}
      />
    </div>
  );
}
