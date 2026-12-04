/**
 * 社内規定。RLS により、会社の管理者には自社の規定、OEM には共有を許可された規定だけが返る。
 * 書き換え（共有の切り替え・削除）も RLS が「自社の編集権限のある管理者」だけに許す。
 */
import "server-only";

import { sql } from "drizzle-orm";

import type { RegisteredPolicy } from "@/constants/local-rules";
import { tenantName } from "@/constants/tenants";
import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";

export interface PolicyList {
  policies: RegisteredPolicy[];
  /** 規定ID → 担当コンサルタント（OEM）に共有しているか */
  shared: Record<string, boolean>;
}

export async function listPolicies(ctx: DalContext): Promise<PolicyList> {
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{
      id: string;
      corp: string;
      file_name: string;
      uploaded_at: string;
      shared_with_partner: boolean;
      rules: { label: string; value: string }[] | null;
    }>(sql`
      select p.id, t.slug as corp, p.file_name, p.shared_with_partner,
             to_char(p.uploaded_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD') as uploaded_at,
             (select json_agg(json_build_object('label', r.category, 'value', r.value) order by r.position)
                from public.policy_rules r where r.policy_id = p.id and r.status <> 'disabled') as rules
        from public.policies p join public.tenants t on t.id = p.tenant_id
       where p.status <> 'archived'
       order by p.uploaded_at desc`);
    return {
      policies: rows.map((r) => ({
        id: r.id,
        corp: r.corp,
        company: tenantName(r.corp),
        file_name: r.file_name,
        uploaded_at: r.uploaded_at,
        rules: r.rules ?? [],
      })),
      shared: Object.fromEntries(rows.map((r) => [r.id, r.shared_with_partner])),
    };
  });
}

/** 共有の切り替え。更新できた行数を返す（権限がなければ RLS で0） */
export async function setPolicyShared(ctx: DalContext, id: string, shared: boolean): Promise<number> {
  const res = await withDbContext(ctx.db, (tx) =>
    tx.execute(sql`update public.policies set shared_with_partner = ${shared}, updated_at = now()
                    where id = ${id}`),
  );
  return res.rowCount ?? 0;
}

/** 削除（証跡のため行は残し、状態を archived にする） */
export async function archivePolicy(ctx: DalContext, id: string): Promise<number> {
  const res = await withDbContext(ctx.db, (tx) =>
    tx.execute(sql`update public.policies set status = 'archived', updated_at = now() where id = ${id}`),
  );
  return res.rowCount ?? 0;
}
