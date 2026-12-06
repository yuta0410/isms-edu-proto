/**
 * constants/*.ts（デモ用の静的データ）から db/seed.sql を生成する。
 *
 *   npm run db:seed:generate
 *
 * - デモ用パートナー `demo`（is_demo = true）配下に、現行デモの3テナントを作る。
 * - constants の受講者・受講記録はそのまま入れ、各社 20〜50 名になるまで
 *   ダミーの受講者と受講記録・学習ログを足す。配信ごとの対象人数と完了人数は
 *   これまでのデモ画面（constants/distribution.ts）の数字に合わせる。
 * - ID と乱数は「種類:キー」から決定的に作る（何度生成しても同じ結果）。
 * - 氏名・メールはすべて架空（メールは予約ドメイン .example）。
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { TENANT_ACCOUNTS } from "@/constants/accounts";
import { STOCK_COURSES } from "@/constants/course-stock";
import { COURSES } from "@/constants/courses";
import { DISTRIBUTIONS } from "@/constants/distribution";
import { ENROLLMENTS } from "@/constants/enrollments";
import { POLICY_PROFILES, REGISTERED_POLICIES } from "@/constants/local-rules";
import { MEMBERS } from "@/constants/members";
import { PARTNER, TENANT_DIRECTORY } from "@/constants/tenants";
import type { CourseStatus, DeliveryGroup } from "@/lib/types";

// ---------------------------------------------------------------------------
// デモの規模（各社の受講者数・グループの人数・部署）
// ---------------------------------------------------------------------------

interface TenantPlan {
  /** 無効（inactive）を除いた受講者数 = 「全社員」配信の対象人数 */
  total: number;
  groups: Partial<Record<Exclude<DeliveryGroup, "全社員">, number>>;
  departments: string[];
}

const TENANT_PLAN: Record<string, TenantPlan> = {
  "smart-flow": {
    total: 30,
    groups: { 管理職: 8, 新入社員: 4 },
    departments: ["開発部", "営業部", "情報システム部", "カスタマーサクセス部", "管理部"],
  },
  chiyoda: {
    total: 22,
    groups: { 管理職: 4, 新入社員: 3 },
    departments: ["コンサルティング第一部", "コンサルティング第二部", "経営企画部", "総務部"],
  },
  "a-corp": {
    total: 48,
    groups: { 管理職: 6, 新入社員: 12 },
    departments: ["製造部", "品質保証部", "営業部", "総務部", "物流部"],
  },
};

/** constants に配信がない受講記録を補うときの完了率 */
const SYNTHETIC_COMPLETION = 0.85;
const PASS_RATE = 80;

const SURNAMES = [
  "佐々木", "山口", "松本", "井上", "木村", "林", "斎藤", "清水", "山崎", "阿部",
  "池田", "橋本", "山下", "石川", "中島", "前田", "藤田", "後藤", "小川", "岡田",
  "村上", "長谷川", "近藤", "石井", "坂本", "遠藤", "青木", "藤井", "西村", "福田",
  "太田", "三浦", "藤原", "岡本", "松田", "中川", "中野", "原田", "小野", "竹内",
];
const GIVEN_NAMES = [
  "陽菜", "結衣", "美咲", "葵", "凛", "さくら", "莉子", "芽依", "花", "真央",
  "彩花", "美月", "千尋", "里奈", "愛", "舞", "遥", "楓", "菜々子", "智子",
  "蓮", "大翔", "悠真", "湊", "陽斗", "颯太", "大輝", "拓海", "翔太", "健太",
  "雄一", "誠", "和也", "達也", "浩二", "直人", "亮介", "慎吾", "隆", "修",
];

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** 「種類:キー」から決定的な UUID（v5 形式）を作る。 */
function uid(kind: string, key: string): string {
  const h = createHash("sha1").update(`isms-edu-seed:${kind}:${key}`).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** 決定的な疑似乱数（mulberry32）。 */
function rng(seed: string): () => number {
  let a = createHash("sha1").update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (r: () => number, min: number, max: number) => min + Math.floor(r() * (max - min + 1));
function shuffle<T>(items: T[], r: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

type SqlValue = string | number | boolean | null | undefined | string[] | Raw;
class Raw {
  constructor(readonly sql: string) {}
}
const raw = (sql: string) => new Raw(sql);
const jsonb = (v: unknown) => raw(`${lit(JSON.stringify(v))}::jsonb`);

function lit(v: SqlValue): string {
  if (v === null || v === undefined) return "null";
  if (v instanceof Raw) return v.sql;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return `array[${v.map(lit).join(", ")}]::text[]`;
  return `'${v.replace(/'/g, "''")}'`;
}

function insert(table: string, rows: Record<string, SqlValue>[], chunk = 500): string {
  if (rows.length === 0) return `-- ${table}: (no rows)\n`;
  const cols = Object.keys(rows[0]);
  const parts: string[] = [];
  for (let i = 0; i < rows.length; i += chunk) {
    const values = rows
      .slice(i, i + chunk)
      .map((r) => `  (${cols.map((c) => lit(r[c])).join(", ")})`)
      .join(",\n");
    parts.push(`insert into ${table} (${cols.join(", ")}) values\n${values};\n`);
  }
  return parts.join("\n");
}

// 時刻は JST の分単位（エポック分）で扱う
const JST_OFFSET_MIN = 9 * 60;
/** "2026-09-25 09:00" / "2026/10/16" / "2026-10-31" → エポック分（JST として解釈） */
function toMin(s: string): number {
  const norm = s.replace(/\//g, "-");
  const full = norm.length <= 10 ? `${norm}T00:00:00Z` : `${norm.replace(" ", "T")}:00Z`;
  return Date.parse(full) / 60_000 - JST_OFFSET_MIN;
}
/** エポック分 → "YYYY-MM-DD HH:mm:ss+09" */
function ts(min: number): string {
  const d = new Date((min + JST_OFFSET_MIN) * 60_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+09`;
}
const DAY = 24 * 60;
/** day 日目の業務時間内（9:00〜18:00）のランダムな時刻 */
function workTime(r: () => number, dayStartMin: number): number {
  const midnight = Math.floor((dayStartMin + JST_OFFSET_MIN) / DAY) * DAY - JST_OFFSET_MIN;
  return midnight + 9 * 60 + randInt(r, 0, 9 * 60 - 1);
}

// ---------------------------------------------------------------------------
// 組み立て
// ---------------------------------------------------------------------------

const out: string[] = [];
const emit = (s: string) => out.push(s);

emit(`-- =============================================================================
-- デモ用シードデータ（自動生成。直接編集しないこと）
--   生成元：constants/*.ts + scripts/db/generate-seed.ts
--   生成コマンド：npm run db:seed:generate   投入：npm run db:seed
--   パートナー slug = 'demo'（is_demo = true）。氏名・メールはすべて架空。
-- =============================================================================
`);

const partnerId = uid("partner", "demo");
const tenantId = (slug: string) => uid("tenant", slug);
const groupId = (tenant: string, name: string) => uid("group", `${tenant}:${name}`);
const courseId = (slug: string) => uid("course", slug);
const versionId = (slug: string, no: number) => uid("course_version", `${slug}:${no}`);

// --- partner / tenants ------------------------------------------------------
emit(
  insert("public.partners", [
    {
      id: partnerId,
      slug: "demo",
      display_name: PARTNER.name,
      brand_name: PARTNER.brand_name,
      is_demo: true,
      status: "active",
    },
  ]),
);

emit(
  insert(
    "public.tenants",
    TENANT_DIRECTORY.map((t) => {
      const acc = TENANT_ACCOUNTS.find((a) => a.tenant_id === t.id);
      return {
        id: tenantId(t.id),
        partner_id: partnerId,
        slug: t.id,
        display_name: t.name,
        industry: t.industry,
        // 契約プラン（0015）：今は「モニター」だけ。デモの見本のプラン名（constants の plan）は画面のデモ表示用
        plan_code: "monitor",
        status: acc?.status ?? "active",
        employee_count: acc?.employee_count ?? null,
        contract_started_on: acc?.contract_started_on ?? null,
        contract_renewal_on: acc?.contract_renewal_on ?? null,
        audit_due_on: acc?.audit_on ?? null,
        audit_type: acc?.audit_type ?? null,
        pass_rate: PASS_RATE,
      };
    }),
  ),
);

// --- groups -----------------------------------------------------------------
const GROUP_KINDS: { name: DeliveryGroup; kind: "all" | "custom" }[] = [
  { name: "全社員", kind: "all" },
  { name: "新入社員", kind: "custom" },
  { name: "管理職", kind: "custom" },
];
emit(
  insert(
    "public.groups",
    TENANT_DIRECTORY.flatMap((t) =>
      GROUP_KINDS.map((g) => ({
        id: groupId(t.id, g.name),
        partner_id: partnerId,
        tenant_id: tenantId(t.id),
        name: g.name,
        kind: g.kind,
      })),
    ),
  ),
);

// --- deliveries（constants の配信 + 受講記録だけがある組み合わせを補う）-------
interface DeliveryPlan {
  key: string;
  id: string;
  corp: string;
  course: string;
  group: DeliveryGroup;
  distributedMin: number;
  dueOn: string;
  autoRemind: boolean;
  channels: string[];
  /** 対象人数（constants の値。補った配信は null = 対象者数から決める） */
  expectedTotal: number | null;
  completedTarget: number | null;
}

const deliveries: DeliveryPlan[] = DISTRIBUTIONS.map((d) => ({
  key: d.id,
  id: uid("delivery", d.id),
  corp: d.corp,
  course: d.course_id,
  group: d.group as DeliveryGroup, // constants の配信は3種類のどれか
  distributedMin: toMin(d.distributed_at),
  dueOn: d.due_on,
  autoRemind: d.auto_remind,
  channels: ["email", ...d.channels],
  expectedTotal: d.total_count,
  completedTarget: d.completed_count,
}));
for (const e of ENROLLMENTS) {
  if (deliveries.some((d) => d.corp === e.corp && d.course === e.course_id)) continue;
  const firstDone = ENROLLMENTS.filter(
    (x) => x.corp === e.corp && x.course_id === e.course_id && x.completed_at,
  )
    .map((x) => toMin(x.completed_at!))
    .sort((a, b) => a - b)[0];
  const start = Math.floor(((firstDone ?? toMin("2026-05-10 09:00")) - 3 * DAY) / DAY) * DAY + 9 * 60;
  deliveries.push({
    key: `${e.corp}:${e.course_id}`,
    id: uid("delivery", `${e.corp}:${e.course_id}`),
    corp: e.corp,
    course: e.course_id,
    group: "全社員",
    distributedMin: start,
    dueOn: ts(start + 30 * DAY).slice(0, 10),
    autoRemind: true,
    channels: ["email"],
    expectedTotal: null,
    completedTarget: null,
  });
}
const deliveryOf = (corp: string, course: string) =>
  deliveries.find((d) => d.corp === corp && d.course === course)!;

// --- members -----------------------------------------------------------------
interface MemberPlan {
  key: string;
  id: string;
  corp: string;
  name: string;
  email: string | null;
  department: string | null;
  status: "active" | "invited" | "inactive";
  groups: Set<DeliveryGroup>;
  lastAccess: string | null;
  dummy: boolean;
}

const members: MemberPlan[] = MEMBERS.map((m) => ({
  key: m.id,
  id: uid("member", m.id),
  corp: m.corp,
  name: m.name,
  email: m.email,
  department: m.department,
  status: m.status,
  groups: new Set(m.groups as DeliveryGroup[]), // constants の受講者は3種類のどれか
  lastAccess: m.last_access ?? null,
  dummy: false,
}));
const memberByName = (corp: string, name: string) =>
  members.find((m) => m.corp === corp && m.name === name);

// 受講記録が進んでいる人は「招待中」ではなく「有効」にする。
// 名簿にない人は追加し、配信先グループにも入れる。
for (const e of ENROLLMENTS) {
  let m = memberByName(e.corp, e.employee_name);
  if (!m) {
    m = {
      key: `${e.corp}:${e.employee_name}`,
      id: uid("member", `${e.corp}:${e.employee_name}`),
      corp: e.corp,
      name: e.employee_name,
      email: null,
      department: null,
      status: "active",
      groups: new Set(["全社員"]),
      lastAccess: null,
      dummy: false,
    };
    members.push(m);
  }
  if (e.status !== "not_started" && m.status === "invited") m.status = "active";
  m.groups.add(deliveryOf(e.corp, e.course_id).group);
}

for (const t of TENANT_DIRECTORY) {
  const plan = TENANT_PLAN[t.id];
  const r = rng(`members:${t.id}`);
  const used = new Set(members.filter((m) => m.corp === t.id).map((m) => m.name));
  const countable = () => members.filter((m) => m.corp === t.id && m.status !== "inactive");

  // ダミー受講者を足して total 名にする
  let n = 1;
  while (countable().length < plan.total) {
    let name: string;
    do {
      name = `${SURNAMES[randInt(r, 0, SURNAMES.length - 1)]} ${GIVEN_NAMES[randInt(r, 0, GIVEN_NAMES.length - 1)]}`;
    } while (used.has(name));
    used.add(name);
    const no = String(n++).padStart(3, "0");
    members.push({
      key: `${t.id}:dummy:${no}`,
      id: uid("member", `${t.id}:dummy:${no}`),
      corp: t.id,
      name,
      email: `learner${no}@${t.id}.example`,
      department: plan.departments[randInt(r, 0, plan.departments.length - 1)],
      status: "active",
      groups: new Set(["全社員"]),
      lastAccess: null,
      dummy: true,
    });
  }

  // 管理職・新入社員を指定人数にする（両方に入る人は作らない）
  for (const [g, size] of Object.entries(plan.groups) as [DeliveryGroup, number][]) {
    const pool = shuffle(
      countable().filter((m) => m.dummy && m.groups.size === 1),
      r,
    );
    while (countable().filter((m) => m.groups.has(g)).length < size && pool.length > 0) {
      pool.pop()!.groups.add(g);
    }
  }
}

emit(
  insert(
    "public.members",
    members.map((m) => ({
      id: m.id,
      partner_id: partnerId,
      tenant_id: tenantId(m.corp),
      name: m.name,
      email: m.email,
      department: m.department,
      status: m.status,
      invited_at: raw("'2026-04-01 09:00:00+09'"),
      last_access_at: null, // 学習ログから後で更新する
    })),
  ),
);
emit(
  insert(
    "public.group_members",
    members.flatMap((m) =>
      [...m.groups]
        .filter((g) => g !== "全社員") // 全社員は kind='all' で暗黙に含む
        .map((g) => ({
          partner_id: partnerId,
          tenant_id: tenantId(m.corp),
          group_id: groupId(m.corp, g),
          member_id: m.id,
        })),
    ),
  ),
);

// --- policies / policy_rules -------------------------------------------------
const policyId = (corp: string) => uid("policy", corp);
emit(
  insert(
    "public.policies",
    REGISTERED_POLICIES.map((p) => ({
      id: policyId(p.corp),
      partner_id: partnerId,
      tenant_id: tenantId(p.corp),
      title: p.file_name.replace(/\.pdf$/i, ""),
      file_name: p.file_name,
      status: "active",
      shared_with_partner: false,
      uploaded_at: ts(toMin(p.uploaded_at) + 10 * 60),
      activated_at: ts(toMin(p.uploaded_at) + 11 * 60),
    })),
  ),
);
emit(
  insert(
    "public.policy_rules",
    REGISTERED_POLICIES.flatMap((p) => {
      const profile = POLICY_PROFILES[p.corp];
      return p.rules.map((rule, i) => {
        const detail = profile?.rules.find((x) => x.label === rule.label);
        return {
          id: uid("policy_rule", `${p.corp}:${i}`),
          partner_id: partnerId,
          tenant_id: tenantId(p.corp),
          policy_id: policyId(p.corp),
          position: i + 1,
          category: rule.label,
          value: rule.value,
          match_keywords: detail?.match ?? [],
          highlight: detail?.highlight ?? null,
          status: "active",
          reviewed_at: ts(toMin(p.uploaded_at) + 11 * 60),
        };
      });
    }),
  ),
);

// --- courses / versions / slides / quizzes -----------------------------------
// 中身のある教材は標準教材（IPA基準・全テナント共通）として登録する
const courseRows: Record<string, SqlValue>[] = COURSES.map((c) => ({
  id: courseId(c.id),
  scope: "standard",
  partner_id: null,
  tenant_id: null,
  slug: c.id,
  title: c.title,
  description: c.description,
  keyword: c.keyword,
  estimated_minutes: c.estimated_minutes,
}));
// 中身のないストック教材は、規定を適用したテナントの下書き教材として登録する
const draftStock = STOCK_COURSES.filter((s) => !COURSES.some((c) => c.id === s.id));
for (const s of draftStock) {
  courseRows.push({
    id: courseId(s.id),
    scope: s.policy_tenant_id ? "tenant" : "standard",
    partner_id: s.policy_tenant_id ? partnerId : null,
    tenant_id: s.policy_tenant_id ? tenantId(s.policy_tenant_id) : null,
    slug: s.id,
    title: s.title,
    description: "",
    keyword: "",
    estimated_minutes: s.estimated_minutes,
  });
}
emit(insert("public.courses", courseRows));

emit(
  insert("public.course_versions", [
    ...COURSES.map((c) => ({
      id: versionId(c.id, 1),
      course_id: courseId(c.id),
      version_no: 1,
      status: "approved",
      change_note: "初版（デモ用シード：IPA基準準拠）",
      generated_by: "seed",
      approved_at: raw("'2026-04-15 09:00:00+09'"),
    })),
    ...draftStock.map((s) => ({
      id: versionId(s.id, 1),
      course_id: courseId(s.id),
      version_no: 1,
      status: "draft",
      change_note: "下書き（デモ用シード：スライド未作成）",
      generated_by: "seed",
      approved_at: null,
    })),
  ]),
);
emit(
  "update public.courses c set current_version_id = v.id\n" +
    "  from public.course_versions v\n" +
    " where v.course_id = c.id and v.status = 'approved';\n",
);
emit(
  insert(
    "public.slides",
    COURSES.flatMap((c) =>
      c.slides.map((s, i) => ({
        id: uid("slide", `${c.id}:1:${i + 1}`),
        course_version_id: versionId(c.id, 1),
        position: i + 1,
        title: s.title,
        bullets: s.bullets,
        narration: s.narration,
      })),
    ),
  ),
);
// 問題の分野（T16 の弱点分析用）。constants/courses.ts はデモの元データのまま変えず、ここで付ける
const SEED_QUIZ_CATEGORY: Record<string, string[]> = {
  "password-mfa": ["password", "password"],
  "personal-info": ["personal_info", "personal_info"],
  phishing: ["phishing", "malware"],
};
emit(
  insert(
    "public.quizzes",
    COURSES.flatMap((c) =>
      c.quiz.map((q, i) => ({
        id: uid("quiz", `${c.id}:1:${i + 1}`),
        course_version_id: versionId(c.id, 1),
        position: i + 1,
        question: q.question,
        options: q.options,
        answer_index: q.answer_index,
        explanation: q.explanation ?? null,
        category: SEED_QUIZ_CATEGORY[c.id]?.[i] ?? null,
      })),
    ),
  ),
);

const courseTitle = (slug: string) =>
  COURSES.find((c) => c.id === slug)?.title ?? STOCK_COURSES.find((s) => s.id === slug)?.title ?? slug;

// 標準教材は、配信の前に各社の承認が要る（0021）。デモの配信に合わせて承認の記録を入れる（承認者は各社の管理者の表示名）
emit(
  `insert into public.tenant_course_approvals (partner_id, tenant_id, course_id, course_version_id, approved_by_label, approved_at)
select distinct on (x.tenant_id, x.version_id) ${lit(partnerId)}::uuid, x.tenant_id::uuid, c.id, v.id, 'デモの管理者', x.at::timestamptz
  from (values
${[...new Map(deliveries.map((d) => [`${tenantId(d.corp)}:${versionId(d.course, 1)}`, d])).values()]
  .map((d) => `    (${lit(tenantId(d.corp))}, ${lit(versionId(d.course, 1))}, ${lit(ts(d.distributedMin - 60))})`)
  .join(",\n")}
  ) as x(tenant_id, version_id, at)
  join public.course_versions v on v.id = x.version_id::uuid
  join public.courses c on c.id = v.course_id
 where c.scope = 'standard'
 order by x.tenant_id, x.version_id, x.at;`,
);
emit(
  insert(
    "public.deliveries",
    deliveries.map((d) => ({
      id: d.id,
      partner_id: partnerId,
      tenant_id: tenantId(d.corp),
      course_version_id: versionId(d.course, 1),
      title: courseTitle(d.course),
      due_on: d.dueOn,
      auto_remind: d.autoRemind,
      channels: d.channels,
      status: "active",
      distributed_at: ts(d.distributedMin),
    })),
  ),
);
emit(
  insert(
    "public.delivery_targets",
    deliveries.map((d) => ({
      id: uid("delivery_target", d.key),
      partner_id: partnerId,
      tenant_id: tenantId(d.corp),
      delivery_id: d.id,
      group_id: groupId(d.corp, d.group),
    })),
  ),
);

// --- enrollments / learning_events -------------------------------------------
const enrollmentRows: Record<string, SqlValue>[] = [];
const eventRows: Record<string, SqlValue>[] = [];
const lastActivity = new Map<string, number>(); // member.id → エポック分
const summary: string[] = [];

for (const d of deliveries) {
  const course = COURSES.find((c) => c.id === d.course)!;
  const slideCount = course.slides.length;
  const r = rng(`enrollments:${d.key}`);
  const targets = members.filter(
    (m) => m.corp === d.corp && m.status !== "inactive" && m.groups.has(d.group),
  );
  if (d.expectedTotal !== null && targets.length !== d.expectedTotal) {
    throw new Error(`delivery ${d.key}: 対象 ${targets.length} 名（期待 ${d.expectedTotal} 名）`);
  }
  const named = new Map(
    ENROLLMENTS.filter((e) => e.corp === d.corp && e.course_id === d.course).map((e) => [
      memberByName(e.corp, e.employee_name)!.id,
      e,
    ]),
  );
  const completedTarget = d.completedTarget ?? Math.round(targets.length * SYNTHETIC_COMPLETION);
  const namedCompleted = [...named.values()].filter((e) => e.status === "completed").length;

  // 名前付きの記録以外を並べ替え、招待中の人は最後に回す（まだログインしていないため）
  const others = shuffle(
    targets.filter((m) => !named.has(m.id)),
    r,
  ).sort((a, b) => Number(a.status === "invited") - Number(b.status === "invited"));
  const status = new Map<string, CourseStatus>();
  others.forEach((m, i) => {
    if (i < completedTarget - namedCompleted && m.status !== "invited") status.set(m.id, "completed");
    else if (m.status !== "invited" && r() < 0.45) status.set(m.id, "in_progress");
    else status.set(m.id, "not_started");
  });

  const dueMin = toMin(d.dueOn) + 18 * 60;
  const spanDays = Math.max(1, Math.floor((dueMin - d.distributedMin) / DAY));
  let done = 0;

  for (const m of targets) {
    const e = named.get(m.id);
    const st: CourseStatus = e ? e.status : status.get(m.id)!;
    const enrollmentId = uid("enrollment", `${d.key}:${m.key}`);
    let startedMin: number | null = null;
    let completedMin: number | null = null;
    let score: number | null = null;
    let attempts = 0;
    let lastSlide = 0;
    const events: { type: string; at: number; slide?: number; sec?: number; payload?: unknown }[] = [];

    if (st === "completed") {
      done++;
      completedMin = e?.completed_at
        ? toMin(e.completed_at)
        : workTime(r, d.distributedMin + randInt(r, 0, Math.max(0, spanDays - 1)) * DAY);
      if (completedMin <= d.distributedMin) completedMin = d.distributedMin + randInt(r, 30, 300);
      score = e?.score_rate ?? [80, 90, 90, 100, 100, 100][randInt(r, 0, 5)];
      attempts = !e && r() < 0.15 ? 2 : 1;
      lastSlide = slideCount;

      // 修了時刻から逆算して学習ログを作る
      const slideSecs = course.slides.map(() => randInt(r, 35, 120));
      const quizSec = course.quiz.length * randInt(r, 20, 45) * attempts;
      startedMin = completedMin - Math.ceil((slideSecs.reduce((a, b) => a + b, 0) + quizSec) / 60) - 1;
      let at = startedMin;
      events.push({ type: "course_start", at });
      slideSecs.forEach((sec, i) => {
        events.push({ type: "slide_view", at, slide: i + 1, sec });
        at += Math.ceil(sec / 60);
      });
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const final = attempt === attempts;
        let correct = 0;
        course.quiz.forEach((q, qi) => {
          const ok = final ? r() < Math.max(score!, 50) / 100 || score === 100 : r() < 0.4;
          if (ok) correct++;
          const selected = ok ? q.answer_index : (q.answer_index + 1 + randInt(r, 0, q.options.length - 2)) % q.options.length;
          events.push({
            type: "quiz_answer",
            at,
            payload: { attempt, quiz_position: qi + 1, selected_index: selected, correct: ok },
          });
        });
        const rate = final ? score! : Math.round((correct / course.quiz.length) * 100);
        events.push({
          type: "quiz_submit",
          at,
          payload: { attempt, score_rate: rate, passed: final ? score! >= PASS_RATE : false },
        });
        at += 1;
      }
      events.push({ type: "course_complete", at: completedMin });
    } else if (st === "in_progress") {
      startedMin = workTime(r, d.distributedMin + randInt(r, 0, Math.max(0, spanDays - 1)) * DAY);
      lastSlide = randInt(r, 1, Math.max(1, slideCount - 1));
      let at = startedMin;
      events.push({ type: "course_start", at });
      for (let i = 1; i <= lastSlide; i++) {
        const sec = randInt(r, 20, 110);
        events.push({ type: "slide_view", at, slide: i, sec });
        at += Math.ceil(sec / 60);
      }
    }

    enrollmentRows.push({
      id: enrollmentId,
      partner_id: partnerId,
      tenant_id: tenantId(d.corp),
      delivery_id: d.id,
      member_id: m.id,
      status: st,
      last_slide_index: lastSlide,
      attempt_count: attempts,
      score_rate: score,
      passed: score === null ? null : score >= PASS_RATE,
      started_at: startedMin === null ? null : ts(startedMin),
      completed_at: completedMin === null ? null : ts(completedMin),
    });
    for (const ev of events) {
      eventRows.push({
        partner_id: partnerId,
        tenant_id: tenantId(d.corp),
        enrollment_id: enrollmentId,
        event_type: ev.type,
        slide_index: ev.slide ?? null,
        duration_sec: ev.sec ?? null,
        payload: jsonb(ev.payload ?? {}),
        occurred_at: ts(ev.at),
      });
      lastActivity.set(m.id, Math.max(lastActivity.get(m.id) ?? 0, ev.at));
    }
  }

  if (d.completedTarget !== null && done !== d.completedTarget) {
    throw new Error(`delivery ${d.key}: 完了 ${done} 名（期待 ${d.completedTarget} 名）`);
  }
  summary.push(`  ${d.corp.padEnd(10)} ${d.course.padEnd(14)} ${d.group}\t${done}/${targets.length}`);
}

emit(insert("public.enrollments", enrollmentRows));
emit(insert("public.learning_events", eventRows));

// 最終アクセス日時：constants の値と学習ログの新しいほう
const lastAccessRows = members
  .map((m) => {
    const fromLog = lastActivity.get(m.id);
    const fromConst = m.lastAccess ? toMin(m.lastAccess) + 9 * 60 : undefined;
    const v = Math.max(fromLog ?? 0, fromConst ?? 0);
    return v > 0 ? `  ('${m.id}'::uuid, '${ts(v)}'::timestamptz)` : null;
  })
  .filter(Boolean);
if (lastAccessRows.length > 0) {
  emit(
    "update public.members m set last_access_at = v.at\n" +
      `  from (values\n${lastAccessRows.join(",\n")}\n  ) as v(id, at)\n` +
      " where m.id = v.id;\n",
  );
}

// ---------------------------------------------------------------------------

const target = join(process.cwd(), "db", "seed.sql");
writeFileSync(target, out.join("\n"), "utf8");
console.log(`wrote ${target}`);
console.log(`  受講者 ${members.length} 名 / 受講記録 ${enrollmentRows.length} 件 / 学習ログ ${eventRows.length} 件`);
console.log("  配信ごとの完了/対象:");
console.log(summary.join("\n"));
