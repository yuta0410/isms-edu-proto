/**
 * 契約プランの機能（0015_plans.sql の plan_features.feature と同じ）。画面・自動テストで共通（DB は使わない）。
 * プランの中身（使える機能・月の上限）は DB の plans / plan_features にある。足し方は docs/plans.md
 */
export const PLAN_FEATURES = ["deck_generate", "deck_customize", "policy_extract", "video_lesson", "video_generate", "phishing_training"] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export const PLAN_FEATURE_LABELS: Record<PlanFeature, string> = {
  deck_generate: "教材の生成（AI）",
  deck_customize: "自社規定の差し込み（AI）",
  policy_extract: "社内規定の読み取り（AI）",
  video_lesson: "動画での受講",
  video_generate: "動画の生成（書き出し）",
  phishing_training: "標的型メール訓練",
};

/** 月の上限の単位（上限を持つ機能だけ） */
export const PLAN_LIMIT_UNIT: Partial<Record<PlanFeature, string>> = {
  deck_generate: "回",
  policy_extract: "件",
};

export interface PlanFeatureState {
  feature: PlanFeature;
  enabled: boolean;
  /** 月の上限（null は上限なし） */
  monthlyLimit: number | null;
}

export interface PlanSummary {
  code: string;
  name: string;
  features: PlanFeatureState[];
}

/** 画面の短い説明（例：教材の生成（AI） 月100回 / 動画での受講）。使えない機能は出さない */
export function describePlan(features: PlanFeatureState[]): string[] {
  return PLAN_FEATURES.flatMap((f) => {
    const s = features.find((x) => x.feature === f);
    if (!s?.enabled) return [];
    const unit = PLAN_LIMIT_UNIT[f];
    return [`${PLAN_FEATURE_LABELS[f]}${unit && s.monthlyLimit !== null ? ` 月${s.monthlyLimit}${unit}まで` : ""}`];
  });
}
