/**
 * デモ用アカウント（NEXT_PUBLIC_DEMO_MODE=true のときだけログイン画面にボタンを出す）。
 * 本物の認証（Better Auth）を通る普通のアカウントで、作成は npm run ops:demo-accounts。
 * パスワードは環境変数 DEMO_ACCOUNT_PASSWORD（サーバー側だけ。ブラウザには渡さない）。
 */
export interface DemoAccount {
  key: string;
  email: string;
  name: string;
  label: string;
  /** 所属：パートナー（OEM）か、会社（slug） */
  scope: { type: "partner"; partnerSlug: string } | { type: "tenant"; tenantSlug: string };
  role: "partner_owner" | "tenant_admin";
}

export const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    key: "oem",
    email: "oem.demo@example.com",
    name: "デモ OEM管理者",
    label: "監査事業会社（OEM管理者）としてログイン",
    scope: { type: "partner", partnerSlug: "demo" },
    role: "partner_owner",
  },
  {
    key: "smart-flow",
    email: "smart-flow.demo@example.com",
    name: "デモ スマートフロー管理者",
    label: "契約企業：スマートフロー（テナント管理者）としてログイン",
    scope: { type: "tenant", tenantSlug: "smart-flow" },
    role: "tenant_admin",
  },
  {
    key: "chiyoda",
    email: "chiyoda.demo@example.com",
    name: "デモ 千代田コンサル管理者",
    label: "契約企業：千代田コンサル（テナント管理者）としてログイン",
    scope: { type: "tenant", tenantSlug: "chiyoda" },
    role: "tenant_admin",
  },
];

export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NEXT_PUBLIC_DEMO_MODE === "true";
}
