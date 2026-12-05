import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { LoginForm } from "@/components/login-form";
import { tenantName, PARTNER } from "@/constants/tenants";
import { auth } from "@/lib/auth";
import { DEMO_ACCOUNTS, isDemoMode } from "@/lib/demo/accounts";

/** 管理者ログイン。ログイン済みなら管理画面へ。 */
export default async function LoginPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session) redirect("/admin/dashboard");

  const demoAccounts = isDemoMode()
    ? DEMO_ACCOUNTS.map((a) => ({
        key: a.key,
        label: a.label,
        sub: a.scope.type === "partner" ? PARTNER.name : tenantName(a.scope.tenantSlug),
      }))
    : [];
  return <LoginForm demoAccounts={demoAccounts} brand={isDemoMode() ? PARTNER.brand_name : null} />;
}
