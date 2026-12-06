/**
 * Drizzle のテーブル定義（問い合わせ用）。
 *
 * DB 構造の「正」は db/migrations/*.sql（手書き SQL）。制約・トリガー・RLS は
 * SQL 側にだけ書き、ここでは列名と型を一致させる。ずれは `npm run db:check`
 * が検出する。drizzle-kit の自動生成（generate）は使わない（db/README.md）。
 */
import {
  bigint,
  boolean,
  date,
  inet,
  integer,
  jsonb,
  numeric,
  pgSchema,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => tstz("created_at").notNull().defaultNow();
const updatedAt = () => tstz("updated_at").notNull().defaultNow();

// ---------------------------------------------------------------------------
// 認証（Better Auth）
// ---------------------------------------------------------------------------

export const authSchema = pgSchema("auth");

export const users = authSchema.table("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = authSchema.table("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: tstz("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const accounts = authSchema.table("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: tstz("access_token_expires_at"),
  refreshTokenExpiresAt: tstz("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** ログインなどの回数制限（Better Auth の rateLimit。0012）。接続元＋API ごとの回数と最後の時刻（ミリ秒）だけ */
export const rateLimits = authSchema.table("rate_limits", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

export const verifications = authSchema.table("verifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: tstz("expires_at").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// 組織
// ---------------------------------------------------------------------------

export const partners = pgTable("partners", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull(),
  displayName: text("display_name").notNull(),
  brandName: text("brand_name").notNull(),
  isDemo: boolean("is_demo").notNull().default(false),
  status: text("status", { enum: ["active", "suspended", "terminated"] }).notNull().default("active"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** 契約プラン（0015。運営が決める。料金は持たない） */
export const plans = pgTable("plans", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  sortOrder: smallint("sort_order").notNull().default(0),
  createdAt: createdAt(),
});

/** プランごとの使える機能と月の上限（null は上限なし） */
export const planFeatures = pgTable(
  "plan_features",
  {
    planCode: text("plan_code").notNull(),
    feature: text("feature", { enum: ["deck_generate", "deck_customize", "policy_extract", "video_lesson", "video_generate", "phishing_training"] }).notNull(),
    enabled: boolean("enabled").notNull().default(false),
    monthlyLimit: integer("monthly_limit"),
  },
  (t) => [primaryKey({ columns: [t.planCode, t.feature] })],
);

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  slug: text("slug").notNull(),
  displayName: text("display_name").notNull(),
  industry: text("industry"),
  /** 契約プラン（0015。plans.code への参照。今は monitor だけ） */
  planCode: text("plan_code").notNull().default("monitor"),
  status: text("status", { enum: ["trial", "active", "suspended", "offboarding", "deleted"] })
    .notNull()
    .default("active"),
  employeeCount: integer("employee_count"),
  contractStartedOn: date("contract_started_on"),
  contractRenewalOn: date("contract_renewal_on"),
  /** 運営のメモ（0020） */
  note: text("note"),
  auditDueOn: date("audit_due_on"),
  auditType: text("audit_type"),
  passRate: smallint("pass_rate").notNull().default(80),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const MEMBERSHIP_ROLES = [
  "platform_admin",
  "platform_support",
  "partner_owner",
  "partner_consultant",
  "tenant_owner",
  "tenant_admin",
  "tenant_viewer",
] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];

export const memberships = pgTable("memberships", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  scopeType: text("scope_type", { enum: ["platform", "partner", "tenant"] }).notNull(),
  partnerId: uuid("partner_id"),
  tenantId: uuid("tenant_id"),
  role: text("role", { enum: MEMBERSHIP_ROLES }).notNull(),
  status: text("status", { enum: ["invited", "active", "disabled"] }).notNull().default("invited"),
  invitedBy: uuid("invited_by"),
  invitedAt: tstz("invited_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// 受講者・グループ
// ---------------------------------------------------------------------------

export const members = pgTable("members", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  userId: uuid("user_id"),
  name: text("name").notNull(),
  email: text("email"),
  employeeCode: text("employee_code"),
  department: text("department"),
  status: text("status", { enum: ["invited", "active", "inactive"] }).notNull().default("invited"),
  invitedAt: tstz("invited_at"),
  lastAccessAt: tstz("last_access_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const groups = pgTable("groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["all", "custom"] }).notNull().default("custom"),
  createdAt: createdAt(),
});

export const groupMembers = pgTable(
  "group_members",
  {
    partnerId: uuid("partner_id").notNull(),
    tenantId: uuid("tenant_id").notNull(),
    groupId: uuid("group_id").notNull(),
    memberId: uuid("member_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.memberId] })],
);

// ---------------------------------------------------------------------------
// 教材
// ---------------------------------------------------------------------------

export const courses = pgTable("courses", {
  id: uuid("id").primaryKey().defaultRandom(),
  scope: text("scope", { enum: ["standard", "partner", "tenant"] }).notNull(),
  partnerId: uuid("partner_id"),
  tenantId: uuid("tenant_id"),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  keyword: text("keyword").notNull().default(""),
  estimatedMinutes: smallint("estimated_minutes").notNull().default(10),
  sourceCourseId: uuid("source_course_id"),
  sourceVersionId: uuid("source_version_id"),
  currentVersionId: uuid("current_version_id"),
  createdBy: uuid("created_by"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  archivedAt: tstz("archived_at"),
  /** 標準教材の提供を取り消した日時（0021。承認した会社には残る） */
  withdrawnAt: tstz("withdrawn_at"),
});

export const courseVersions = pgTable("course_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  courseId: uuid("course_id").notNull(),
  partnerId: uuid("partner_id"),
  tenantId: uuid("tenant_id"),
  versionNo: integer("version_no").notNull(),
  status: text("status", { enum: ["draft", "approved", "retired"] }).notNull().default("draft"),
  changeNote: text("change_note").notNull().default(""),
  generatedBy: text("generated_by", { enum: ["ai", "manual", "seed"] }).notNull().default("manual"),
  appliedPolicyId: uuid("applied_policy_id"),
  contentSha256: text("content_sha256"),
  createdBy: uuid("created_by"),
  createdAt: createdAt(),
  approvedBy: uuid("approved_by"),
  approvedAt: tstz("approved_at"),
  /** 監修の状態（T14）。標準教材：下書き＝提供前、承認済み＝運営が各社に提供（各社の承認は tenant_course_approvals。0021）。unsupervised＝監修前、supervised＝監修済み */
  supervision: text("supervision", { enum: ["unsupervised", "supervised"] }).notNull().default("unsupervised"),
  /** 作るときに選んだもの（0019）。video・both なら承認したときに動画の書き出しを依頼する */
  outputKind: text("output_kind", { enum: ["slides", "video", "both"] }).notNull().default("slides"),
});

export const slides = pgTable("slides", {
  id: uuid("id").primaryKey().defaultRandom(),
  courseVersionId: uuid("course_version_id").notNull(),
  partnerId: uuid("partner_id"),
  tenantId: uuid("tenant_id"),
  position: smallint("position").notNull(),
  title: text("title").notNull(),
  bullets: text("bullets").array().notNull().default([]),
  narration: text("narration").notNull().default(""),
  layout: text("layout"),
  visual: jsonb("visual"),
  emphasis: jsonb("emphasis"),
  sources: jsonb("sources").notNull().default([]),
  /** 構成の中での役割（T10 の section。T14） */
  section: text("section", { enum: ["intro", "incident", "risk", "rule", "company_rule", "summary"] }),
});

export const quizzes = pgTable("quizzes", {
  id: uuid("id").primaryKey().defaultRandom(),
  courseVersionId: uuid("course_version_id").notNull(),
  partnerId: uuid("partner_id"),
  tenantId: uuid("tenant_id"),
  position: smallint("position").notNull(),
  question: text("question").notNull(),
  options: text("options").array().notNull(),
  answerIndex: smallint("answer_index").notNull(),
  explanation: text("explanation"),
  optionExplanations: text("option_explanations").array(),
  category: text("category"),
});

// ---------------------------------------------------------------------------
// 社内規定
// ---------------------------------------------------------------------------

export const policies = pgTable("policies", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  title: text("title").notNull(),
  fileName: text("file_name").notNull(),
  storagePath: text("storage_path"),
  fileSha256: text("file_sha256"),
  status: text("status", {
    enum: ["uploaded", "extracting", "review", "active", "archived", "failed"],
  })
    .notNull()
    .default("uploaded"),
  sharedWithPartner: boolean("shared_with_partner").notNull().default(false),
  extractedText: text("extracted_text"),
  uploadedBy: uuid("uploaded_by"),
  uploadedAt: tstz("uploaded_at").notNull().defaultNow(),
  activatedAt: tstz("activated_at"),
  updatedAt: updatedAt(),
});

export const policyRules = pgTable("policy_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  policyId: uuid("policy_id").notNull(),
  position: smallint("position").notNull().default(1),
  category: text("category").notNull(),
  value: text("value").notNull(),
  articleRef: text("article_ref"),
  matchKeywords: text("match_keywords").array().notNull().default([]),
  highlight: text("highlight"),
  sourceExcerpt: text("source_excerpt"),
  status: text("status", { enum: ["pending", "active", "disabled"] }).notNull().default("pending"),
  reviewedBy: uuid("reviewed_by"),
  reviewedAt: tstz("reviewed_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// 配信・受講
// ---------------------------------------------------------------------------

export const deliveries = pgTable("deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  courseVersionId: uuid("course_version_id").notNull(),
  title: text("title").notNull(),
  dueOn: date("due_on").notNull(),
  autoRemind: boolean("auto_remind").notNull().default(true),
  channels: text("channels", { enum: ["email", "line", "slack"] })
    .array()
    .notNull()
    .default(["email"]),
  status: text("status", { enum: ["scheduled", "active", "closed", "cancelled"] })
    .notNull()
    .default("active"),
  distributedAt: tstz("distributed_at").notNull().defaultNow(),
  createdBy: uuid("created_by"),
  /** 受講形式（0014。slides＝スライド / video＝動画。動画のない教材では video にできない） */
  learningMode: text("learning_mode", { enum: ["slides", "video"] }).notNull().default("slides"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const deliveryTargets = pgTable("delivery_targets", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  deliveryId: uuid("delivery_id").notNull(),
  groupId: uuid("group_id").notNull(),
});

export const ENROLLMENT_STATUSES = ["not_started", "in_progress", "completed"] as const;

export const enrollments = pgTable("enrollments", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  deliveryId: uuid("delivery_id").notNull(),
  memberId: uuid("member_id").notNull(),
  status: text("status", { enum: ENROLLMENT_STATUSES }).notNull().default("not_started"),
  lastSlideIndex: smallint("last_slide_index").notNull().default(0),
  attemptCount: smallint("attempt_count").notNull().default(0),
  scoreRate: smallint("score_rate"),
  passed: boolean("passed"),
  startedAt: tstz("started_at"),
  completedAt: tstz("completed_at"),
  lastRemindedAt: tstz("last_reminded_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  /** 動画の視聴（0014。書き込みは app.learner_record_video だけ） */
  videoId: uuid("video_id"),
  videoRanges: jsonb("video_ranges").notNull().default([]),
  videoCheckedAt: tstz("video_checked_at"),
  videoCompletedAt: tstz("video_completed_at"),
});

export const LEARNING_EVENT_TYPES = [
  "course_start",
  "slide_view",
  "quiz_answer",
  "quiz_submit",
  "course_complete",
  "video_play",
  "video_open",
  "video_seek_blocked",
  "video_pause",
  "video_progress",
] as const;

export const learningEvents = pgTable("learning_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  enrollmentId: uuid("enrollment_id").notNull(),
  eventType: text("event_type", { enum: LEARNING_EVENT_TYPES }).notNull(),
  slideIndex: smallint("slide_index"),
  durationSec: integer("duration_sec"),
  payload: jsonb("payload").notNull().default({}),
  occurredAt: tstz("occurred_at").notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// 証跡・監査ログ
// ---------------------------------------------------------------------------

export const evidenceReports = pgTable("evidence_reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  reportNo: text("report_no").notNull(),
  title: text("title").notNull(),
  filters: jsonb("filters").notNull().default({}),
  snapshot: jsonb("snapshot").notNull(),
  snapshotSha256: text("snapshot_sha256").notNull(),
  pdfSha256: text("pdf_sha256"),
  pdfStoragePath: text("pdf_storage_path"),
  verifyToken: text("verify_token")
    .notNull()
    .default(sql`replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')`),
  issuedBy: uuid("issued_by"),
  issuedAt: tstz("issued_at").notNull().defaultNow(),
});

export const auditEvents = pgTable("audit_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  occurredAt: tstz("occurred_at").notNull().defaultNow(),
  actorUserId: uuid("actor_user_id"),
  actorLabel: text("actor_label"),
  partnerId: uuid("partner_id"),
  tenantId: uuid("tenant_id"),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  metadata: jsonb("metadata").notNull().default({}),
  ip: inet("ip"),
  userAgent: text("user_agent"),
});

// ---------------------------------------------------------------------------
// 受講者のログインリンクとログイン状態（T06）。アプリからは直接読み書きできず、
// app.issue_learner_link() などの関数経由で使う（db/migrations/0002_learner_auth.sql）
// ---------------------------------------------------------------------------
export const learnerLinkTokens = pgTable("learner_link_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  memberId: uuid("member_id").notNull(),
  deliveryId: uuid("delivery_id"),
  tokenHash: text("token_hash").notNull(),
  expiresAt: tstz("expires_at").notNull(),
  usedAt: tstz("used_at"),
  createdBy: uuid("created_by"),
  createdAt: createdAt(),
});

export const learnerSessions = pgTable("learner_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  memberId: uuid("member_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  expiresAt: tstz("expires_at").notNull(),
  lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
  revokedAt: tstz("revoked_at"),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// メールの送信履歴（T07。追記専用。db/migrations/0003_mail_logs.sql）
// ---------------------------------------------------------------------------
export const mailLogs = pgTable("mail_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  deliveryId: uuid("delivery_id"),
  memberId: uuid("member_id"),
  kind: text("kind", { enum: ["delivery", "auto_reminder", "manual_reminder", "link_request", "phishing"] }).notNull(),
  toAddress: text("to_address"),
  providerId: text("provider_id"),
  status: text("status", { enum: ["sent", "failed", "skipped_no_email", "skipped_quota"] }).notNull(),
  error: text("error"),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// 教材生成（Claude API）の履歴（T09）。結果の書き込みは1回だけ、削除は不可
// ---------------------------------------------------------------------------

export const aiGenerations = pgTable("ai_generations", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id"),
  userId: uuid("user_id").notNull(),
  keyword: text("keyword").notNull(),
  model: text("model").notNull(),
  status: text("status", { enum: ["running", "succeeded", "failed", "invalid_output"] }).notNull().default("running"),
  attempts: smallint("attempts").notNull().default(0),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  durationMs: integer("duration_ms"),
  error: text("error"),
  courseVersionId: uuid("course_version_id"),
  createdAt: createdAt(),
  finishedAt: tstz("finished_at"),
  /** 種類（T14）：教材生成／規定の抽出／本文の書き起こし。月の上限は教材生成だけを数える */
  kind: text("kind", { enum: ["deck", "standard_deck", "policy_extract", "policy_transcribe"] }).notNull().default("deck"),
  policyId: uuid("policy_id"),
});

/** Claude API の呼び出しごとの使用量（0013。追記のみ。プロンプト・返答の中身は持たない。tenant_id が空は運営の分） */
export const aiApiCalls = pgTable("ai_api_calls", {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: createdAt(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id"),
  userId: uuid("user_id"),
  feature: text("feature", {
    enum: ["deck_generate", "deck_customize", "standard_deck", "policy_extract", "policy_transcribe", "phishing_mail"],
  }).notNull(),
  generationId: uuid("generation_id"),
  attempt: smallint("attempt").notNull().default(1),
  requestedModel: text("requested_model").notNull(),
  model: text("model").notNull(),
  fallbackCount: smallint("fallback_count").notNull().default(0),
  status: text("status", { enum: ["succeeded", "invalid_output", "refused", "failed"] }).notNull(),
  errorCode: text("error_code"),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
  cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
  durationMs: integer("duration_ms"),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
});

/** 書き出した動画（0014。R2 の MP4 を教材の版に紐づける。tenant_id が空は全社共通。書き込みは運営のスクリプトだけ） */
export const courseVideos = pgTable("course_videos", {
  id: uuid("id").primaryKey().defaultRandom(),
  courseVersionId: uuid("course_version_id").notNull(),
  partnerId: uuid("partner_id"),
  tenantId: uuid("tenant_id"),
  lessonId: text("lesson_id").notNull(),
  storagePath: text("storage_path").notNull(),
  posterPath: text("poster_path"),
  sha256: text("sha256").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  durationSec: numeric("duration_sec", { precision: 8, scale: 3 }).notNull(),
  chapters: jsonb("chapters").notNull(),
  voiceCredit: text("voice_credit"),
  renderSeconds: integer("render_seconds"),
  renderedAt: tstz("rendered_at"),
  uploadedAt: tstz("uploaded_at").notNull().defaultNow(),
});

/** 動画の書き出しの依頼（0017。1回の依頼につき1行・追記のみ。依頼は app.request_render だけ） */
export const renderJobs = pgTable("render_jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  createdAt: tstz("created_at").notNull().defaultNow(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id"),
  courseVersionId: uuid("course_version_id").notNull(),
  requestedBy: uuid("requested_by"),
  contentHash: text("content_hash").notNull(),
  voice: text("voice").notNull(),
  outputKey: text("output_key").notNull(),
});

/** 書き出しの依頼の状態の記録（0017。追記のみ。今の状態は最後の行） */
export const renderJobEvents = pgTable("render_job_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  jobId: uuid("job_id").notNull(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id"),
  createdAt: tstz("created_at").notNull().defaultNow(),
  status: text("status", { enum: ["queued", "rendering", "succeeded", "failed"] }).notNull(),
  error: text("error"),
  durationSec: numeric("duration_sec", { precision: 8, scale: 3 }),
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  renderSeconds: numeric("render_seconds", { precision: 10, scale: 1 }),
  chapters: jsonb("chapters"),
  courseVideoId: uuid("course_video_id"),
  /** 順番待ち（サーバーが 429）の回数・次に依頼し直す時刻・送る本文（0018） */
  attempt: smallint("attempt"),
  retryAt: tstz("retry_at"),
  payload: jsonb("payload"),
});

/** 標準教材の各社の承認（0021。追記のみ。書けるのは app.approve_provided_course だけ） */
export const tenantCourseApprovals = pgTable("tenant_course_approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  courseId: uuid("course_id").notNull(),
  courseVersionId: uuid("course_version_id").notNull(),
  approvedBy: uuid("approved_by"),
  approvedByLabel: text("approved_by_label").notNull(),
  approvedAt: tstz("approved_at").notNull().defaultNow(),
  note: text("note"),
});

/** 標的型攻撃メール訓練（0022。宛先・記録は DB の関数だけが書く。見られるのは自社の管理者だけ） */
export const phishingCampaigns = pgTable("phishing_campaigns", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  title: text("title").notNull(),
  theme: text("theme").notNull(),
  difficulty: text("difficulty", { enum: ["easy", "normal", "hard"] }).notNull(),
  senderKind: text("sender_kind", { enum: ["internal", "partner", "public"] }).notNull(),
  senderName: text("sender_name").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  hints: jsonb("hints").notNull().default(sql`'[]'::jsonb`),
  reportGuide: text("report_guide"),
  source: text("source", { enum: ["ai", "manual"] }).notNull().default("manual"),
  status: text("status", { enum: ["draft", "sent"] }).notNull().default("draft"),
  createdBy: uuid("created_by"),
  createdAt: tstz("created_at").notNull().defaultNow(),
  updatedAt: tstz("updated_at").notNull().defaultNow(),
  sentAt: tstz("sent_at"),
  sentBy: uuid("sent_by"),
});

export const phishingTargets = pgTable("phishing_targets", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  campaignId: uuid("campaign_id").notNull(),
  memberId: uuid("member_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  toAddress: text("to_address").notNull(),
  sendStatus: text("send_status", { enum: ["pending", "sent", "failed"] }).notNull().default("pending"),
  providerId: text("provider_id"),
  sendError: text("send_error"),
  sentAt: tstz("sent_at"),
  clickedAt: tstz("clicked_at"),
  clickCount: integer("click_count").notNull().default(0),
  reportLinkAt: tstz("report_link_at"),
  reportedAt: tstz("reported_at"),
  reportedBy: uuid("reported_by"),
  createdAt: tstz("created_at").notNull().defaultNow(),
});

export const phishingEvents = pgTable("phishing_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerId: uuid("partner_id").notNull(),
  tenantId: uuid("tenant_id").notNull(),
  campaignId: uuid("campaign_id").notNull(),
  targetId: uuid("target_id").notNull(),
  eventType: text("event_type", { enum: ["sent", "send_failed", "click", "report_link", "report_marked", "report_unmarked"] }).notNull(),
  actorUserId: uuid("actor_user_id"),
  occurredAt: tstz("occurred_at").notNull().defaultNow(),
});
