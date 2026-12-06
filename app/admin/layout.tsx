import { redirect } from "next/navigation";

import { AdminFrame } from "@/components/admin/admin-frame";
import { NoAccess } from "@/components/admin/no-access";
import { showManualFor } from "@/lib/manual/server";
import { getAdminContext } from "@/lib/session";
import { WorkspaceProvider } from "@/lib/workspace";

/**
 * 管理画面の認証ガード（サーバー側）。
 * ログインしていなければログイン画面へ、所属（memberships）がなければ案内を出す。
 * proxy.ts はクッキーの有無だけを見る下見で、本当の確認はここで行う。
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getAdminContext();
  if (!ctx) redirect("/");
  if (!ctx.session) return <NoAccess email={ctx.user.email} suspended={ctx.suspended} />;
  return (
    <WorkspaceProvider session={ctx.session}>
      <AdminFrame showManual={showManualFor(ctx.session.mode === "oem" ? "oem" : "tenant_admin")}>{children}</AdminFrame>
    </WorkspaceProvider>
  );
}
