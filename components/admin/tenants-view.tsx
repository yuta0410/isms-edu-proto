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
import {
  PLAN_LABEL,
  parseDate,
  formatFullDate,
  type PlanCode,
  type TenantAccount,
  type TenantStatus,
} from "@/constants/accounts";
import { getTenantProfile } from "@/constants/tenants";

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
export function TenantsScreen({ accounts }: { accounts: TenantAccount[] }) {
  return (
    <OemOnly>
      <TenantsView accounts={accounts} />
    </OemOnly>
  );
}

function TenantsView({ accounts }: { accounts: TenantAccount[] }) {
  const [notice, setNotice] = useState(false);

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
        {/* 画面からの開設は未実装（運営スクリプトで開設する） */}
        <Button size="sm" className="gap-2" onClick={() => setNotice(true)}>
          <Plus className="size-3.5" />
          新規テナント開設
        </Button>
      </header>

      <div className="mx-auto max-w-6xl px-6 py-6">
        {notice && (
          <div className="mb-6 flex items-center gap-4 rounded-lg border bg-card px-4 py-4 text-sm duration-200 animate-in fade-in">
            <Plus className="size-4 text-primary" />
            <span className="flex-1">
              画面からの開設はまだできません。新しい会社の開設と管理者の招待は、運営が
              <code className="mx-1 text-xs">npm run ops:tenant:create</code>・
              <code className="mx-1 text-xs">npm run ops:invite</code>
              で行います。
            </span>
            <button
              type="button"
              onClick={() => setNotice(false)}
              className="text-muted-foreground hover:text-foreground"
              aria-label="閉じる"
            >
              <X className="size-4" />
            </button>
          </div>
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
              利用プラン・登録社員数・契約状況を確認できます。
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>企業名</TableHead>
                  <TableHead>利用プラン</TableHead>
                  <TableHead className="text-right">登録社員数</TableHead>
                  <TableHead>テナント管理者</TableHead>
                  <TableHead>契約更新日</TableHead>
                  <TableHead>ステータス</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.map((t) => {
                  const profile = getTenantProfile(t.tenant_id);
                  const status = STATUS_META[t.status];
                  return (
                    <TableRow key={t.tenant_id}>
                      <TableCell>
                        <span className="flex flex-col">
                          <span className="font-medium">
                            {t.name ?? profile?.name ?? t.tenant_id}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {t.industry ?? profile?.industry}
                          </span>
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant={PLAN_VARIANT[t.plan]}>
                          {PLAN_LABEL[t.plan]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {t.employee_count} 名
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {t.admin_name}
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
