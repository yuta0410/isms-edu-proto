"use client";

import { useState } from "react";
import {
  Plus,
  RefreshCw,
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
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { OemOnly } from "@/components/oem-only";
import { STICKY_CELL, STICKY_HEAD } from "@/lib/sticky-column";
import { type AdminRowView, NewTenantForm, TenantAdminsCell, TenantStatusButton } from "@/components/admin/tenant-onboarding";
import {
  PLAN_LABEL,
  parseDate,
  formatFullDate,
  type PlanCode,
  type TenantAccount,
  type TenantStatus,
} from "@/constants/accounts";
import { describePlan, type PlanSummary } from "@/lib/plans";
import { formatDuration, type VideoWatchTenantRow } from "@/lib/video-watch";
import { EmptyState } from "@/components/empty-state";

const PLAN_VARIANT: Record<PlanCode, "muted" | "info" | "default"> = {
  light: "muted",
  standard: "info",
  premium: "default",
};

const STATUS_META: Record<
  TenantStatus,
  { label: string; variant: "success" | "warning" | "destructive" }
> = {
  active: { label: "稼働中", variant: "success" },
  // trial は画面に出さない（DAL で active に寄せている）。型を満たすための保険
  trial: { label: "稼働中", variant: "success" },
  suspended: { label: "停止中", variant: "destructive" },
};

/** 顧客・アカウント管理。データは app/admin/tenants/page.tsx が DAL（RLS つき）から渡す */
export function TenantsScreen({
  accounts,
  plans = {},
  videoStats,
  manage,
}: {
  accounts: TenantAccount[];
  /** 企業（slug）ごとの契約プラン（0015。DB から。変更の画面は料金が決まってから作る） */
  plans?: Record<string, PlanSummary>;
  /** 企業ごとの動画の視聴の集計（0016。受講者個人は出さない）。デモの見本では渡さない */
  videoStats?: VideoWatchTenantRow[];
  /** 開設・招待・停止（0020）。運営（パートナーの管理者）だけが使える。デモの見本では渡さない */
  manage?: { canManage: boolean; admins: AdminRowView[]; takenSlugs: string[] };
}) {
  return (
    <OemOnly>
      <TenantsView accounts={accounts} plans={plans} manage={manage} />
      {videoStats && <VideoWatchByTenant rows={videoStats} />}
    </OemOnly>
  );
}

function TenantsView({
  accounts,
  plans,
  manage,
}: {
  accounts: TenantAccount[];
  plans: Record<string, PlanSummary>;
  manage?: { canManage: boolean; admins: AdminRowView[]; takenSlugs: string[] };
}) {
  const canManage = manage?.canManage === true;
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const totalEmployees = accounts.reduce(
    (a, t) => a + t.employee_count,
    0,
  );
  const activeCount = accounts.filter(
    (t) => t.status === "active",
  ).length;

  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center justify-between gap-4 border-b bg-card px-6">
        <div className="flex items-center gap-4">
          <div>
            <h1 className="font-heading text-base font-semibold">
              顧客・アカウント管理
            </h1>
            <p className="text-xs text-muted-foreground">
              システムを利用中の契約企業（テナント）
            </p>
          </div>
        </div>
        <Button
          size="sm"
          className="gap-2"
          onClick={() => {
            if (canManage) setOpening(true);
            else setNotice("新規テナントの開設と管理者の招待は、運営（パートナーの管理者）だけが行えます。");
          }}
        >
          <Plus className="size-3.5" />
          新規テナント開設
        </Button>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        {notice && (
          <div className="mb-6 flex items-center gap-4 rounded-lg border bg-card px-4 py-4 text-sm duration-200 animate-in fade-in">
            <Plus className="size-4 text-primary" />
            <span role="status" className="flex-1">
              {notice}
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-muted-foreground hover:text-foreground"
              aria-label="閉じる"
            >
              <X className="size-4" />
            </button>
          </div>
        )}

        {opening && canManage && (
          <NewTenantForm
            takenSlugs={manage?.takenSlugs ?? []}
            onClose={() => setOpening(false)}
            onDone={(m) => {
              setOpening(false);
              setNotice(m);
            }}
          />
        )}

        <StatRow
          items={[
            { label: "契約企業数", value: `${accounts.length} 社` },
            { label: "稼働中", value: `${activeCount} 社` },
            {
              label: "総登録社員数",
              value: `${totalEmployees.toLocaleString("ja-JP")} 名`,
            },
          ]}
        />

        <Card>
          <CardHeader>
            <CardTitle>契約企業一覧</CardTitle>
            <CardDescription>
              利用プラン（使える機能と月の上限）・登録社員数・契約状況を確認できます。プランの変更は運営が行います。
            </CardDescription>
          </CardHeader>
          <CardContent>
            {/* 横に流れても、どの行がどの会社か分かるよう企業名の列を左に固定する */}
            <Table data-testid="tenants-table">
              <TableHeader>
                <TableRow>
                  <TableHead className={STICKY_HEAD}>企業名</TableHead>
                  <TableHead>利用プラン</TableHead>
                  <TableHead className="text-right">登録社員数</TableHead>
                  <TableHead>テナント管理者</TableHead>
                  <TableHead>契約更新日</TableHead>
                  <TableHead>ステータス</TableHead>
                  {canManage && <TableHead>操作</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.map((t) => {
                  const status = STATUS_META[t.status];
                  return (
                    <TableRow key={t.tenant_id} className="group">
                      <TableCell className={STICKY_CELL} data-testid="tenant-name-cell">
                        <span className="flex flex-col">
                          <span className="font-medium">
                            {t.name ?? t.tenant_id}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {t.industry}
                          </span>
                        </span>
                      </TableCell>
                      <TableCell>
                        {plans[t.tenant_id] ? (
                          <span className="flex flex-col gap-1">
                            <Badge variant="info" className="w-fit">
                              {plans[t.tenant_id].name}
                            </Badge>
                            <span className="block max-w-64 text-xs whitespace-normal text-muted-foreground">
                              {describePlan(plans[t.tenant_id].features).join("／") || "使える機能なし"}
                            </span>
                          </span>
                        ) : (
                          <Badge variant={PLAN_VARIANT[t.plan] ?? "muted"}>
                            {PLAN_LABEL[t.plan] ?? t.plan}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {t.employee_count} 名
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {canManage && t.db_id ? (
                          <TenantAdminsCell
                            tenantId={t.db_id}
                            admins={manage!.admins.filter((a) => a.tenantId === t.db_id)}
                            onNotice={setNotice}
                          />
                        ) : (
                          t.admin_name
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        <span className="flex items-center gap-2">
                          <RefreshCw className="size-3.5" />
                          {t.contract_renewal_on ? formatFullDate(parseDate(t.contract_renewal_on)) : "—"}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant={status.variant}>
                          <CheckCircle2 className="size-3" />
                          {status.label}
                        </Badge>
                      </TableCell>
                      {canManage && (
                        <TableCell>
                          {t.db_id && (
                            <TenantStatusButton
                              tenantId={t.db_id}
                              name={t.name ?? t.tenant_id}
                              suspended={t.status === "suspended"}
                              onNotice={setNotice}
                            />
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** OEM：企業ごとの動画の視聴の集計（受講者個人は出さない。平均は視聴した人が5人以上の企業だけ） */
function VideoWatchByTenant({ rows }: { rows: VideoWatchTenantRow[] }) {
  return (
    <section aria-label="動画の視聴（企業ごとの集計）" className="mx-auto max-w-6xl px-6 pb-8">
      <h2 className="mb-1 text-sm font-semibold">動画の視聴（企業ごとの集計）</h2>
      <p className="mb-2 text-xs text-muted-foreground">
        動画で受講する配信の集計です。受講者一人ひとりの記録は、各社の管理者だけが見られます。平均と再生時間は、視聴した人が5人以上の企業だけ出します。
      </p>
      {rows.length === 0 ? (
        <EmptyState>まだ契約企業がありません。</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>企業</TableHead>
                <TableHead className="text-right">動画の配信</TableHead>
                <TableHead className="text-right">対象者</TableHead>
                <TableHead className="text-right">視聴した人</TableHead>
                <TableHead className="text-right">最後まで視聴</TableHead>
                <TableHead className="text-right">平均の見た範囲</TableHead>
                <TableHead className="text-right">再生した合計／1人あたり</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.tenantName}>
                  <TableCell className="font-medium">{r.tenantName}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.videoDeliveries}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.learners}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.viewers}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.completed}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.avgWatchedPct === null ? "—" : `${r.avgWatchedPct}%`}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.totalPlayedSec === null ? "—" : `${formatDuration(r.totalPlayedSec)}／${formatDuration(r.avgPlayedSec)}`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
