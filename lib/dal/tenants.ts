/**
 * 契約企業（OEM の顧客・アカウント管理と監査スケジュール用）。
 * RLS により OEM には担当の会社、会社の管理者には自社だけが返る。
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { PlanCode, TenantAccount, TenantStatus } from "@/constants/accounts";
import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";

export async function listTenantAccounts(ctx: DalContext): Promise<TenantAccount[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{
      tenant_id: string;
      name: string;
      industry: string | null;
      plan: PlanCode;
      employee_count: number | null;
      status: string;
      contract_started_on: string | null;
      contract_renewal_on: string | null;
      audit_on: string | null;
      audit_type: string | null;
      admin_name: string | null;
      db_id: string;
      note: string | null;
    }>(sql`
      select t.id as db_id, t.note, t.slug as tenant_id, t.display_name as name, t.industry, t.plan_code as plan,
             t.employee_count, t.status,
             t.contract_started_on::text, t.contract_renewal_on::text,
             t.audit_due_on::text as audit_on, t.audit_type,
             (select u.name from public.memberships m join auth.users u on u.id = m.user_id
               where m.tenant_id = t.id and m.status = 'active' and m.role in ('tenant_owner', 'tenant_admin')
               order by m.role = 'tenant_owner' desc, m.created_at limit 1) as admin_name
        from public.tenants t
       where t.status <> 'deleted'
       order by t.display_name`),
  );
  return rows.map((r) => ({
    ...r,
    employee_count: r.employee_count ?? 0,
    // trial（モニター企業）は内部の判定（AI 生成の上限など）にだけ使い、画面には出さない。表示上は稼働中と同じ
    status: (["active", "trial"].includes(r.status) ? "active" : "suspended") as TenantStatus,
    contract_started_on: r.contract_started_on ?? "",
    contract_renewal_on: r.contract_renewal_on ?? "",
    audit_on: r.audit_on ?? "",
    audit_type: r.audit_type ?? "",
    admin_name: r.admin_name ?? "未招待",
  }));
}
