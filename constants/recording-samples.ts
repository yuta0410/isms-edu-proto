/**
 * 操作マニュアル動画の録画用の見本（manual/ の録画用のビルド NEXT_PUBLIC_MANUAL_RECORDING=1 のときだけ使う）。
 * 本番・デモのビルドでは使わない（値はビルドのときに埋め込まれ、条件が偽になる分岐ごと消える。
 * manual/README.md の「本番のビルドに混ざらないことの確認」で、.next に文言が無いことを確かめる）。
 * 会社は録画用のサンプルデータ（manual/lib/seed.ts）の架空の会社。
 */
import type { Opportunity } from "@/constants/accounts";

export const RECORDING_OPPORTUNITIES: Opportunity[] = [
  {
    id: "rec-opp-1",
    tenant_id: "sample-shoji",
    tenant_name: "サンプル商事株式会社",
    title: "標的型メールの抜き打ち訓練（追加オプション）",
    weak_category: "標的型メール・フィッシング",
    incorrect_rate: 42,
    source: "weakness",
    amount_yen: 180000,
    stage: "not_proposed",
    created_on: "2026-12-01",
    next_action: "弱点分析の結果を添えて提案メールを送る",
    email:
      "サンプル商事株式会社\nご担当者様\n\n確認テストの結果、「標的型メール・フィッシング」の分野で不正解が多く見られました。\n抜き打ちの訓練メールで、実際の場面での見分け方を確かめる追加オプションをご提案します。\n\n（録画用の見本の文面です）",
  },
  {
    id: "rec-opp-2",
    tenant_id: "mihon-kogyo",
    tenant_name: "見本工業株式会社",
    title: "維持審査に向けた直前対策の研修",
    weak_category: null,
    incorrect_rate: null,
    source: "audit",
    amount_yen: 250000,
    stage: "proposing",
    created_on: "2026-11-20",
    next_action: "研修の日程の候補を3つ送る",
  },
  {
    id: "rec-opp-3",
    tenant_id: "sample",
    tenant_name: "サンプル株式会社",
    title: "パスワード管理の追加研修（管理職向け）",
    weak_category: "パスワード・認証",
    incorrect_rate: 35,
    source: "weakness",
    amount_yen: 120000,
    stage: "won",
    created_on: "2026-11-05",
    next_action: "研修の資料を準備する",
  },
];
