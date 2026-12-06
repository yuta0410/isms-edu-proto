// Shared data structures for the information security education tool.
// Keys are snake_case to stay n8n / Structured-Output friendly.

/** スライドの見せ方。bullets＝箇条書き / flow＝手順の流れ / compare＝「ラベル：内容」の対比 */
export type SlideLayout = "bullets" | "flow" | "compare";
/**
 * スライドの出典（T12）。public は決まった公開資料（lib/sources.ts）、instruction は管理者の追加指示、
 * policy は社内規定の条文（T13 の規定ルールから付く）
 */
export type SlideSource =
  | { kind: "public"; key: string; title: string }
  | { kind: "instruction"; title: string }
  | { kind: "policy"; title: string; clause: string; policyId?: string; ruleId?: string };

/** 教材の構成の中での役割（T10。順番と枚数は lib/deck-rules.ts） */
export type SlideSection = "intro" | "incident" | "risk" | "rule" | "company_rule" | "summary";

export interface Slide {
  title: string;
  bullets: string[];
  narration: string;
  /** 見せ方。省略時は bullets（受講画面・動画で共通） */
  layout?: SlideLayout;
  /** 図解の部品の指定（例：mfa_flow / leak_routes）。省略時は図解なし */
  visual?: string;
  /** 画面で強調する語 */
  emphasis?: string[];
  /** 構成の中での役割（AI 生成。T10）。デモのデータにはない */
  section?: SlideSection;
  /** 出典（T12。公開資料・管理者の追加指示・社内規定の条文） */
  sources?: SlideSource[];
}

export interface QuizQuestion {
  question: string;
  options: string[];
  /** Zero-based index into `options` for the correct answer. */
  answer_index: number;
  explanation?: string;
  /** 選択肢ごとの解説（options と同じ順番・同じ数。T11） */
  option_explanations?: string[];
  /** 問題のカテゴリ（T11。弱点分析 T16 で使う） */
  category?: QuizCategory;
}

/** 確認テストの問題のカテゴリ（T11。表示名は lib/deck-rules.ts の QUIZ_CATEGORIES） */
export type QuizCategory =
  | "password" | "phishing" | "removable_media" | "personal_info" | "telework"
  | "sns" | "incident_report" | "physical" | "malware" | "cloud";

export interface SlideDeck {
  keyword: string;
  /** 以下3つは AI 生成で付く（T09）。デモのデータにはない */
  title?: string;
  description?: string;
  estimated_minutes?: number;
  slides: Slide[];
  quiz: QuizQuestion[];
}

/** A published course: presentation metadata + slide deck + quiz. */
export interface Course {
  id: string;
  title: string;
  description: string;
  estimated_minutes: number;
  keyword: string;
  slides: Slide[];
  quiz: QuizQuestion[];
}

/** File formats accepted as AI-learning reference material. */
export type MaterialFormat = "PPTX" | "PDF";

/** Ingestion status of a reference material in the RAG knowledge base. */
export type MaterialStatus = "learning" | "learned";

/**
 * A reference document uploaded by a consultant for the AI to learn from
 * (e.g. client-provided P-mark / ISMS audit materials, JIPDEC guidelines).
 * In production these would be rows in a Supabase `materials` table, chunked
 * and embedded into the IPA knowledge base.
 */
export interface Material {
  id: string;
  name: string;
  format: MaterialFormat;
  uploaded_at: string;
  status: MaterialStatus;
}

/** A delivery target audience inside a tenant company. */
export type DeliveryGroup = "全社員" | "新入社員" | "管理職";

/** Notification channels a distribution can fan out to. */
export type NotifyChannel = "line" | "slack";

/**
 * A tenant (customer company). The learner portal is themed and filtered per
 * tenant via the `corp` URL parameter, so each company sees only the courses
 * distributed to it. In production this maps to a Supabase `tenants` table.
 */
export interface Tenant {
  corp: string; // short code used in URLs, e.g. "A"
  name: string; // 表示名, e.g. "A株式会社"
  portal_label: string; // ヘッダー見出し
  logo_label: string; // ロゴエリアの文言
  accent: "sky" | "violet" | "emerald"; // テナント別アクセントカラー
  logo_url?: string; // 修了証・ポータルに出すロゴ画像。未登録なら頭文字のマークで代替
  course_ids: string[]; // 配信中の教材ID
}

/**
 * One row of the distribution dashboard: a course delivered to a company's
 * group, with current completion progress.
 */
export interface DistributionRecord {
  id: string;
  course_id: string;
  course_title: string;
  corp: string;
  corp_name: string;
  /** 対象グループ名。DB のグループは各社が自由に作るため文字列（T04）。OEM には見えないので "—" */
  group: string;
  distributed_at: string;
  due_on: string; // 受講期限 YYYY-MM-DD
  auto_remind: boolean; // 期限3日前に未受講者へ自動リマインド
  total_count: number;
  completed_count: number;
  channels: NotifyChannel[];
  /** 受講形式（V07）。slides＝スライド / video＝動画 */
  learning_mode?: "slides" | "video";
  /** その会社で使える動画があるか（あれば受講形式を動画にできる） */
  has_video?: boolean;
}

export type CourseStatus = "not_started" | "in_progress" | "completed";

export interface ProgressRecord {
  id: string;
  employee_name: string;
  company_name: string;
  course_title: string;
  status: CourseStatus;
  completed_at: string | null;
  score_rate: number | null; // 0-100
}
