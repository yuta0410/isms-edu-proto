/**
 * ホーム（ダッシュボード）の集計の型（T16）。サーバー（lib/dal/insights.ts）と画面で共通に使う。
 */
import type { QuizCategory } from "@/lib/types";

/** 弱点とみなす不正解率（%）と、判断に必要な最低の回答数 */
export const WEAK_RATE = 25;
export const MIN_ANSWERS = 5;

/** カテゴリ別の確認テストの結果（各受講の初回の回答） */
export interface CategoryStat {
  category: QuizCategory;
  answered: number;
  incorrect: number;
  learners: number;
  incorrectRate: number;
}

/** 弱点の分野に関係する標準教材（承認済みの版の確認テストに、その分野の問題があるもの） */
export interface SuggestedCourse {
  slug: string;
  title: string;
  minutes: number;
  /** その分野の問題の数（多いほど、その分野を詳しく扱う） */
  questions: number;
  supervised: boolean;
  /** この会社で最後に配信した日（未配信なら null） */
  lastDeliveredOn: string | null;
  /** 自社が今の版を承認済みか（未承認なら配信の前に教材ライブラリで承認する。0021） */
  approved: boolean;
}

export interface CategorySuggestion {
  category: QuizCategory;
  incorrectRate: number;
  courses: SuggestedCourse[];
}

/** 期限が近い（または過ぎた）、未完了の受講者がいる配信 */
export interface DueDelivery {
  deliveryId: string;
  title: string;
  dueOn: string;
  /** 期限までの日数（日本時間。負なら期限切れ） */
  daysLeft: number;
  total: number;
  completed: number;
  pending: number;
}

export interface TenantInsights {
  categories: CategoryStat[];
  suggestions: CategorySuggestion[];
  due: DueDelivery[];
}

/** OEM 向け：会社×カテゴリの集計（回答した受講者が5人以上の分野だけ） */
export interface OemCategoryStat extends CategoryStat {
  corp: string;
}

export const rateOf = (incorrect: number, answered: number) =>
  answered > 0 ? Math.round((incorrect / answered) * 100) : 0;
