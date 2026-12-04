"use server";

import { revalidatePath } from "next/cache";

import { requireDalContext } from "@/lib/dal/context";
import { archivePolicy, setPolicyShared } from "@/lib/dal/policies";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 社内規定を担当コンサルタント（OEM）に共有する／やめる */
export async function setPolicySharedAction(id: string, shared: boolean): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const ctx = await requireDalContext();
  const n = await setPolicyShared(ctx, id, Boolean(shared));
  revalidatePath("/admin/materials");
  return { ok: n === 1 };
}

/** 社内規定を学習データから外す（行は残す） */
export async function archivePolicyAction(id: string): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const ctx = await requireDalContext();
  const n = await archivePolicy(ctx, id);
  revalidatePath("/admin/materials");
  return { ok: n === 1 };
}
