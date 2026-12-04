/**
 * 社内規定（ローカルルール）のデモ用シード（scripts/db/generate-seed.ts だけが使う）。
 * 実際の規定は T13 で、PDF → Claude API でルールを抽出 → 管理者が確認・有効化して DB に保存する。
 */

export interface LocalRule {
  /** ルールのカテゴリ名（例：パスワード） */
  label: string;
  /** 抽出された規定値（例：12文字以上を必須） */
  value: string;
  /** このルールを発火させるスライド本文中のキーワード */
  match: string[];
  /** スライド内に表示する強調ハイライト文 */
  highlight: string;
}

export interface PolicyProfile {
  id: string;
  file_name: string;
  company: string;
  rules: LocalRule[];
}

export const POLICY_PROFILES: Record<string, PolicyProfile> = {
  d: {
    id: "d",
    file_name: "D社：厳格セキュリティ規定.pdf",
    company: "D社",
    rules: [
      {
        label: "パスワード",
        value: "12文字以上を必須",
        match: ["パスワード", "認証情報"],
        highlight:
          "🚨 当社のルール：パスワードは【12文字以上】が必須です（社内規定第4条より）",
      },
      {
        label: "USBメモリ",
        value: "原則社内持ち込み禁止",
        match: ["USB", "外部媒体", "記録媒体", "持ち出し", "持ち込み"],
        highlight:
          "🚨 当社のルール：USBメモリは【原則社内持ち込み禁止】です（社内規定より）",
      },
      {
        label: "リモートワーク",
        value: "事前申請制",
        match: ["リモート", "在宅", "テレワーク"],
        highlight: "🚨 当社のルール：リモートワークは【事前申請制】です",
      },
    ],
  },
  e: {
    id: "e",
    file_name: "E社：リモートワーク重視規定.pdf",
    company: "E社",
    rules: [
      {
        label: "パスワード",
        value: "8文字以上＋多要素認証",
        match: ["パスワード", "認証情報"],
        highlight:
          "🚨 当社のルール：パスワードは【8文字以上】＋【多要素認証(MFA)】が必須です",
      },
      {
        label: "USBメモリ",
        value: "会社支給品のみ許可（暗号化必須）",
        match: ["USB", "外部媒体", "記録媒体", "持ち出し", "持ち込み"],
        highlight:
          "🚨 当社のルール：USBメモリは【会社支給品のみ許可】（暗号化必須）です",
      },
      {
        label: "リモートワーク",
        value: "原則自由（カフェ利用可）",
        match: ["リモート", "在宅", "テレワーク"],
        highlight:
          "🚨 当社のルール：リモートワークは【原則自由】（カフェ等の社外利用も可）です",
      },
    ],
  },
  // 契約テナント（株式会社スマートフロー）の登録済み規定。テナントモードでは
  // 教材生成時にこのプロファイルが自動適用される（キー＝テナントID）。
  "smart-flow": {
    id: "smart-flow",
    file_name: "ISMS情報セキュリティ基本規程_v2.0.pdf",
    company: "株式会社スマートフロー",
    rules: [
      {
        label: "パスワード",
        value: "8文字以上＋多要素認証（MFA）を推奨",
        match: ["パスワード", "認証情報"],
        highlight:
          "🚨 当社のルール：パスワードは【8文字以上】＋【多要素認証(MFA)】を設定してください",
      },
      {
        label: "標的型メール",
        value: "不審メールは即時に情報システム部へ報告",
        match: ["メール", "フィッシング", "誤送信"],
        highlight:
          "🚨 当社のルール：不審なメールは開かずに【ただちに情報システム部へ報告】してください",
      },
      {
        label: "USBメモリ",
        value: "会社支給品のみ許可（暗号化必須）",
        match: ["USB", "外部媒体", "記録媒体", "持ち出し", "持ち込み"],
        highlight:
          "🚨 当社のルール：USBメモリは【会社支給品のみ許可】（暗号化必須）です",
      },
    ],
  },
  chiyoda: {
    id: "chiyoda",
    file_name: "情報管理規程_2026年度版.pdf",
    company: "千代田コンサルティング株式会社",
    rules: [
      {
        label: "パスワード",
        value: "12文字以上・90日ごとの変更を必須",
        match: ["パスワード", "認証情報"],
        highlight:
          "🚨 当社のルール：パスワードは【12文字以上】かつ【90日ごとの変更】が必須です",
      },
      {
        label: "情報の持ち出し",
        value: "事前承認制（部門長の承認が必要）",
        match: ["持ち出し", "共有", "USB", "外部媒体", "記録媒体"],
        highlight:
          "🚨 当社のルール：情報の持ち出しは【部門長の事前承認】が必要です",
      },
      {
        label: "クリアデスク",
        value: "離席時の書類・端末の施錠を徹底",
        match: ["置き忘れ", "端末", "紛失", "離席"],
        highlight:
          "🚨 当社のルール：離席時は【書類・端末を必ず施錠】してください（クリアデスク）",
      },
    ],
  },
};

/** テナントIDに紐づく社内規定プロファイル（未登録なら null）。 */
/** 規定から抽出された条文ルール（詳細確認で表示）。 */
export interface ExtractedRule {
  label: string;
  value: string;
}

export interface RegisteredPolicy {
  id: string;
  corp: string; // EVIDENCE_COMPANIES の corp に対応
  company: string;
  file_name: string;
  uploaded_at: string; // "2026/06/10"
  rules: ExtractedRule[];
}

export const REGISTERED_POLICIES: RegisteredPolicy[] = [
  {
    id: "rp1",
    corp: "smart-flow",
    company: "株式会社スマートフロー",
    file_name: "ISMS情報セキュリティ基本規程_v2.0.pdf",
    uploaded_at: "2026/05/28",
    rules: [
      { label: "パスワード", value: "8文字以上＋多要素認証（MFA）を推奨" },
      { label: "標的型メール", value: "不審メールは即時に情報システム部へ報告" },
      { label: "USBメモリ", value: "会社支給品のみ許可（暗号化必須）" },
    ],
  },
  {
    id: "rp2",
    corp: "chiyoda",
    company: "千代田コンサルティング株式会社",
    file_name: "情報管理規程_2026年度版.pdf",
    uploaded_at: "2026/06/02",
    rules: [
      { label: "パスワード", value: "12文字以上・90日ごとの変更を必須" },
      { label: "情報の持ち出し", value: "事前承認制（部門長の承認が必要）" },
      { label: "クリアデスク", value: "離席時の書類・端末の施錠を徹底" },
    ],
  },
];
