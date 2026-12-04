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

/** 日時を日本時間の「YYYY-MM-DD HH:mm」にする（画面の既存表記と同じ） */
export function formatJst(d: Date | null): string | null {
  if (!d) return null;
  const p = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
  return p.slice(0, 16);
}
