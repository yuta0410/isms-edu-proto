"use client";

import { createContext, useContext, useMemo } from "react";
import { useRouter } from "next/navigation";

import type { TenantProfile } from "@/constants/tenants";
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

/**
 * tenantId は会社の slug（例：smart-flow）。tenants は見てよい会社の一覧（DB・RLS つき）。
 * 会社名などは DB の値を使う（運営スクリプトで追加した会社は constants にないため）。
 */
/** パートナー（OEM 事業者）の会社名・表示名。DB の partners の値（デモの定数は使わない） */
export interface PartnerInfo {
  name: string;
  brand_name: string;
}

export type Session = ({ mode: "oem" } | { mode: "tenant"; tenantId: string }) & {
  tenants: TenantProfile[];
  partner: PartnerInfo;
};

// --- context ---
interface WorkspaceBase {
  partner: PartnerInfo;
  /** 見てよい会社（OEM は担当の会社すべて、会社の管理者は自社だけ） */
  tenants: TenantProfile[];
  /** 会社の slug → 表示名 */
  tenantName: (slug: string) => string;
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
  const tenants = session.tenants;
  const base = {
    partner: session.partner,
    tenants,
    tenantName: (slug: string) => tenants.find((t) => t.id === slug)?.name ?? slug,
  };
  if (session.mode === "oem") {
    return { ...base, mode: "oem", isOem: true, tenantId: null, tenant: null };
  }
  const tenant = tenants.find((t) => t.id === session.tenantId);
  if (!tenant) return null;
  return { ...base, mode: "tenant", isOem: false, tenantId: tenant.id, tenant };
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
