/**
 * DAL（データ取得層）の共通部品。画面からのデータ取得はすべて lib/dal/ を通し、
 * DB には必ず withDbContext() で「誰が・どの会社／パートナーとして」を渡して接続する。
 * 本当のデータ分離は RLS（db/migrations/0001_rls_policies.sql）が行う。
 */
import "server-only";

import { redirect } from "next/navigation";

import type { DbContext } from "@/lib/db";
import { getAdminContext, type AdminContext } from "@/lib/session";

export interface DalContext {
  admin: AdminContext;
  db: DbContext;
  isOem: boolean;
}

/** ログイン中の管理者の文脈。未ログインならログイン画面へ（layout で確認済みのはず） */
export async function requireDalContext(): Promise<DalContext> {
  const admin = await getAdminContext();
  if (!admin?.session) redirect("/");
  const isOem = admin.session.mode === "oem";
  return {
    admin,
    isOem,
    db: {
      userId: admin.user.id,
      tenantId: isOem ? null : admin.tenantDbId,
      partnerId: isOem ? admin.partnerDbId : null,
    },
  };
}

/** API（route handler）用：ログインしていなければ null（画面へのリダイレクトはしない） */
export async function getDalContext(): Promise<DalContext | null> {
  const admin = await getAdminContext();
  if (!admin?.session) return null;
  const isOem = admin.session.mode === "oem";
  return {
    admin,
    isOem,
    db: { userId: admin.user.id, tenantId: isOem ? null : admin.tenantDbId, partnerId: isOem ? admin.partnerDbId : null },
  };
}

/** 日時を日本時間の「YYYY-MM-DD HH:mm」にする（lib/format-jst.ts。next/navigation などを読まずに使えるよう分けた） */
export { formatJst } from "@/lib/format-jst";
