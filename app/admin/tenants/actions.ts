"use server";

import { revalidatePath } from "next/cache";

import { requireDalContext } from "@/lib/dal/context";
import { createTenant, inviteTenantAdmin, type InviteResult, setTenantStatus } from "@/lib/dal/tenant-admin";
import { ADMIN_ROLES, type AdminInput, type NewTenantInput, PLAN_CHOICES, type TenantAdminRole } from "@/lib/tenant-onboarding";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

function cleanAdmin(raw: unknown): AdminInput {
  const a = (raw ?? {}) as Record<string, unknown>;
  const role = ADMIN_ROLES.some((r) => r.value === a.role) ? (a.role as TenantAdminRole) : "tenant_owner";
  return { name: text(a.name, 200), email: text(a.email, 300), role };
}

/** 新規テナント開設（運営だけ。DB でも確かめる） */
export async function createTenantAction(raw: unknown): Promise<{ ok: boolean; errors?: string[]; invites?: InviteResult[] }> {
  const ctx = await requireDalContext();
  const r = (raw ?? {}) as Record<string, unknown>;
  const input: NewTenantInput = {
    name: text(r.name, 200),
    slug: text(r.slug, 60).toLowerCase(),
    plan: PLAN_CHOICES.some((p) => p.code === r.plan) ? (r.plan as NewTenantInput["plan"]) : PLAN_CHOICES[0].code,
    admins: Array.isArray(r.admins) ? r.admins.slice(0, 10).map(cleanAdmin) : [],
    renewalOn: text(r.renewalOn, 10),
    note: text(r.note, 2000),
  };
  const res = await createTenant(ctx, input);
  if (!res.ok) return { ok: false, errors: res.errors };
  revalidatePath("/admin/tenants");
  return { ok: true, invites: res.invites };
}

/** 管理者の追加招待・招待の送り直し */
export async function inviteAdminAction(tenantId: string, raw: unknown, resend = false): Promise<{ ok: boolean; error?: string; invite?: InviteResult }> {
  if (!UUID.test(tenantId)) return { ok: false, error: "対象の会社が見つかりません" };
  const ctx = await requireDalContext();
  const res = await inviteTenantAdmin(ctx, tenantId, cleanAdmin(raw), { resend });
  if (res.ok) revalidatePath("/admin/tenants");
  return res;
}

/** 会社の状態（稼働中 ⇄ 停止中） */
export async function setTenantStatusAction(tenantId: string, status: string): Promise<{ ok: boolean; error?: string }> {
  if (!UUID.test(tenantId) || (status !== "active" && status !== "suspended")) return { ok: false, error: "対象の会社が見つかりません" };
  const ctx = await requireDalContext();
  const res = await setTenantStatus(ctx, tenantId, status);
  if (res.ok) revalidatePath("/admin/tenants");
  return res;
}
