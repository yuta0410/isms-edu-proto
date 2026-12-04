"use server";

import { requireDalContext } from "@/lib/dal/context";
import { getActivePolicyRules } from "@/lib/dal/policies";

/** 生成画面に出す「この教材に反映される社内規定のルール」（有効な規定の有効なルールだけ） */
export async function getActivePolicyRulesAction(): Promise<
  { policyTitle: string; category: string; value: string; articleRef: string }[]
> {
  const ctx = await requireDalContext();
  const rules = await getActivePolicyRules(ctx);
  return rules.map((r) => ({ policyTitle: r.policyTitle, category: r.category, value: r.value, articleRef: r.articleRef }));
}
