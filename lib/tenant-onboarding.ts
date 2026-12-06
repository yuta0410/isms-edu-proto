/**
 * 新規テナント開設の入力の決まり（画面とサーバーで共通）。DB でも同じ決まりを確かめる（0000・0020）
 */
export const PLAN_CHOICES = [{ code: "monitor", label: "モニター" }] as const;
export type PlanChoice = (typeof PLAN_CHOICES)[number]["code"];
export const ADMIN_ROLES = [
  { value: "tenant_owner", label: "管理者（責任者）" },
  { value: "tenant_admin", label: "管理者" },
] as const;
export type TenantAdminRole = (typeof ADMIN_ROLES)[number]["value"];
export const INVITE_EXPIRES_HOURS = 72;
export const MAX_ADMINS = 5;

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,39}$/;
// DB（0020）と同じ形。全角の空白・@ を含まない、ドメインに「.」がある
export const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export interface AdminInput {
  name: string;
  email: string;
  role: TenantAdminRole;
}

export interface NewTenantInput {
  name: string;
  slug: string;
  plan: PlanChoice;
  admins: AdminInput[];
  /** YYYY-MM-DD。空なら未設定 */
  renewalOn: string;
  note: string;
}

/** 会社名から識別名の案を作る。英数字があればそれを使い、なければ「tenant-」と乱数 */
export function suggestSlug(name: string, random: () => string = () => Math.random().toString(36).slice(2, 6)): string {
  const ascii = name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return ascii.length >= 2 ? ascii : `tenant-${random()}`;
}

/** 識別名を重ならない形にする（acme → acme-2 → acme-3 …） */
export function uniqueSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) {
    const s = `${base.slice(0, 36)}-${i}`;
    if (!used.has(s)) return s;
  }
}

export function validateAdmin(a: AdminInput): string | null {
  if (!a.name.trim()) return "管理者の氏名を入れてください";
  if (a.name.trim().length > 100) return "管理者の氏名は100文字までです";
  if (!EMAIL_PATTERN.test(a.email.trim()) || a.email.trim().length > 254) return `メールアドレスの形が正しくありません（${a.email.trim() || "空"}）`;
  if (!ADMIN_ROLES.some((r) => r.value === a.role)) return "管理者の役割が正しくありません";
  return null;
}

/** 入力の確認。重複（会社名・識別名）は DB を見て確かめる（lib/dal/tenant-admin.ts） */
export function validateNewTenant(input: NewTenantInput): string[] {
  const errors: string[] = [];
  const name = input.name.trim();
  if (!name) errors.push("会社名を入れてください");
  else if (name.length > 100) errors.push("会社名は100文字までです");
  if (!SLUG_PATTERN.test(input.slug)) errors.push("識別名は英小文字・数字・ハイフンで2〜40文字（先頭は英小文字か数字）にしてください");
  if (!PLAN_CHOICES.some((p) => p.code === input.plan)) errors.push("プランを選んでください");
  if (input.admins.length === 0) errors.push("管理者を1人以上入れてください");
  if (input.admins.length > MAX_ADMINS) errors.push(`管理者は一度に${MAX_ADMINS}人までです`);
  for (const a of input.admins) {
    const e = validateAdmin(a);
    if (e) errors.push(e);
  }
  const emails = input.admins.map((a) => a.email.trim().toLowerCase());
  if (new Set(emails).size !== emails.length) errors.push("同じメールアドレスが2回入っています");
  if (input.renewalOn && (!/^\d{4}-\d{2}-\d{2}$/.test(input.renewalOn) || Number.isNaN(Date.parse(input.renewalOn)))) {
    errors.push("契約の更新日の形が正しくありません");
  }
  if (input.note.length > 1000) errors.push("メモは1000文字までです");
  return errors;
}
