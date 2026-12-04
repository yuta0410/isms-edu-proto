"use server";

import { revalidatePath } from "next/cache";

import { recordAudit } from "@/lib/dal/audit";
import { requireDalContext } from "@/lib/dal/context";
import {
  archivePolicy,
  deactivatePolicy,
  getPolicyReview,
  saveReview,
  setPolicyShared,
  type PolicyReview,
  type ReviewedRule,
} from "@/lib/dal/policies";
import { POLICY_RULE_CATEGORY_LABELS } from "@/lib/deck-rules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 社内規定を担当コンサルタント（OEM）に共有する／やめる */
export async function setPolicySharedAction(id: string, shared: boolean): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const ctx = await requireDalContext();
  const n = await setPolicyShared(ctx, id, Boolean(shared));
  revalidatePath("/admin/materials");
  return { ok: n === 1 };
}

/** 社内規定を削除する（行は残し、教材生成にも使わなくなる） */
export async function archivePolicyAction(id: string): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const ctx = await requireDalContext();
  const n = await archivePolicy(ctx, id);
  if (n === 1) await recordAudit(ctx, { action: "policy.archive", targetType: "policy", targetId: id });
  revalidatePath("/admin/materials");
  return { ok: n === 1 };
}

/** 確認画面に出す規定とルール */
export async function getPolicyReviewAction(id: string): Promise<PolicyReview | null> {
  if (!UUID.test(id)) return null;
  const ctx = await requireDalContext();
  return getPolicyReview(ctx, id);
}

/** 確認・修正の保存（activate なら有効化して教材生成に使う） */
export async function savePolicyReviewAction(
  id: string,
  input: { title: string; rules: ReviewedRule[]; activate: boolean },
): Promise<{ ok: boolean; error?: string }> {
  if (!UUID.test(id)) return { ok: false, error: "規定が見つかりません" };
  const title = String(input?.title ?? "").trim().slice(0, 100);
  if (!title) return { ok: false, error: "規定の名称を入力してください" };
  const raw = Array.isArray(input?.rules) ? input.rules.slice(0, 40) : [];
  const rules: ReviewedRule[] = [];
  for (const r of raw) {
    const value = String(r?.value ?? "").trim().slice(0, 80);
    if (!value) return { ok: false, error: "規定値が空のルールがあります（不要なら削除してください）" };
    const category = POLICY_RULE_CATEGORY_LABELS.includes(String(r?.category)) ? String(r.category) : "その他";
    rules.push({
      id: r?.id && UUID.test(String(r.id)) ? String(r.id) : null,
      category,
      value,
      articleRef: String(r?.articleRef ?? "").trim().slice(0, 40),
      sourceExcerpt: String(r?.sourceExcerpt ?? "").trim().slice(0, 400),
      enabled: Boolean(r?.enabled),
    });
  }
  if (input.activate && !rules.some((r) => r.enabled)) {
    return { ok: false, error: "使うルールが1つもありません。1つ以上を「使う」にしてから有効にしてください" };
  }
  const ctx = await requireDalContext();
  const res = await saveReview(ctx, id, { title, rules, activate: Boolean(input.activate) });
  if (res.ok && input.activate) {
    await recordAudit(ctx, {
      action: "policy.activate",
      targetType: "policy",
      targetId: id,
      metadata: { title, rules: rules.length, enabled_rules: rules.filter((r) => r.enabled).length },
    });
  }
  revalidatePath("/admin/materials");
  return res;
}

/** 有効化を取り消す（確認中に戻し、教材生成に使わなくなる） */
export async function deactivatePolicyAction(id: string): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const ctx = await requireDalContext();
  const n = await deactivatePolicy(ctx, id);
  if (n === 1) await recordAudit(ctx, { action: "policy.deactivate", targetType: "policy", targetId: id });
  revalidatePath("/admin/materials");
  return { ok: n === 1 };
}
