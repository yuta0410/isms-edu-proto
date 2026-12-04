"use client";

import { createContext, useContext, useMemo } from "react";
import { useRouter } from "next/navigation";

import {
  PARTNER,
  getTenantProfile,
  type TenantProfile,
} from "@/constants/tenants";
import { authClient } from "@/lib/auth-client";

/**
 * ワークスペース（ログイン中の利用者が「どの会社／パートナーとして」使っているか）。
 *
 * - "tenant": 契約企業の管理者として、自社（tenantId）のデータだけを扱う。
 * - "oem":    監査事業者（OEMパートナー）として、担当テナントを横断して扱う。
 *
 * 値はサーバー（app/admin/layout.tsx）が Better Auth のセッションと DB の
 * memberships から決めて渡す。ブラウザ側では保存しない（T03 で localStorage を廃止）。
 * データ分離は DB の RLS で強制する。
 */
export type WorkspaceMode = "tenant" | "oem";

/** tenantId は会社の slug（例：smart-flow）。画面のデモデータ（constants）と同じキー */
export type Session = { mode: "oem" } | { mode: "tenant"; tenantId: string };

// --- context ---
interface WorkspaceBase {
  partner: typeof PARTNER;
}

export type Workspace = WorkspaceBase &
  (
    | { mode: "oem"; isOem: true; tenantId: null; tenant: null }
    | { mode: "tenant"; isOem: false; tenantId: string; tenant: TenantProfile }
  );

export type TenantWorkspace = Extract<Workspace, { mode: "tenant" }>;

interface SessionContextValue {
  workspace: Workspace | null;
  /** ログアウトしてログイン画面に戻る */
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

function toWorkspace(session: Session): Workspace | null {
  if (session.mode === "oem") {
    return {
      mode: "oem",
      isOem: true,
      tenantId: null,
      tenant: null,
      partner: PARTNER,
    };
  }
  const tenant = getTenantProfile(session.tenantId);
  if (!tenant) return null;
  return {
    mode: "tenant",
    isOem: false,
    tenantId: tenant.id,
    tenant,
    partner: PARTNER,
  };
}

export function WorkspaceProvider({
  session,
  children,
}: {
  session: Session;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const value = useMemo<SessionContextValue>(
    () => ({
      workspace: toWorkspace(session),
      signOut: async () => {
        await authClient.signOut();
        router.replace("/");
        router.refresh();
      },
    }),
    [session, router],
  );

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

/** ワークスペースとログアウト。管理画面（WorkspaceProvider の内側）で使う。 */
export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error("useSession must be used within <WorkspaceProvider>");
  }
  return ctx;
}

/**
 * 認証済みワークスペース。管理画面はサーバーの認証ガード（app/admin/layout.tsx）の
 * 内側でだけ描画されるため、ここでは必ず存在する。
 */
export function useWorkspace(): Workspace {
  const { workspace } = useSession();
  if (!workspace) {
    throw new Error("useWorkspace requires an authenticated session");
  }
  return workspace;
}

/** テナント専用画面向け：テナントモードであることを保証して返す。 */
export function useTenantWorkspace(): TenantWorkspace {
  const ws = useWorkspace();
  if (ws.isOem) {
    throw new Error("useTenantWorkspace requires a tenant session");
  }
  return ws;
}
