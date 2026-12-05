"use server";

import { requireDalContext } from "@/lib/dal/context";
import { getActivePolicyRules } from "@/lib/dal/policies";
import { aiConfig } from "@/lib/ai/config";
import { priceFor, usdJpy } from "@/lib/ai/pricing";
import type { EstimateBasis } from "@/lib/generate-options";
import { renderCostUsdPerHour } from "@/lib/render/contract";

/** 生成画面に出す「この教材に反映される社内規定のルール」（有効な規定の有効なルールだけ） */
export async function getActivePolicyRulesAction(): Promise<
  { policyTitle: string; category: string; value: string; articleRef: string }[]
> {
  const ctx = await requireDalContext();
  const rules = await getActivePolicyRules(ctx);
  return rules.map((r) => ({ policyTitle: r.policyTitle, category: r.category, value: r.value, articleRef: r.articleRef }));
}

/** 生成の前に出す見込みの元（使うモデルの単価・為替・書き出しの単価）。ログインした管理者・OEM だけ */
export async function getEstimateBasisAction(): Promise<EstimateBasis> {
  await requireDalContext();
  const model = aiConfig().model;
  const p = model ? priceFor(model) : null;
  return {
    price: p ? { input: p.input, output: p.output, cacheRead: p.cacheRead, cacheWrite5m: p.cacheWrite5m } : null,
    usdJpy: usdJpy(),
    renderUsdPerHour: renderCostUsdPerHour(),
  };
}
