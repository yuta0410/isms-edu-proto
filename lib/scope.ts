import type { TenantProfile } from "@/constants/tenants";
import type { Workspace } from "@/lib/workspace";

/**
 * データスコープ層。画面はデータを直接 constants から読まず、ここを通して
 * 「現在のワークスペースが見てよい行」だけを受け取る。
 *
 * UI で要素を隠すだけでなくデータ自体を絞ることで、テナントモードの画面には
 * 他社の行がそもそも渡らない（実運用の RLS と同じ考え方）。
 */

/** 現在のワークスペースが参照できるテナント一覧。 */
export function visibleTenants(ws: Workspace): TenantProfile[] {
  // 一覧はサーバーが DB（RLS つき）から渡したもの。会社の管理者には自社だけが入っている
  return ws.isOem ? ws.tenants : ws.tenants.filter((t) => t.id === ws.tenantId);
}

/** 行配列をテナント単位で絞り込む。 */
export function scopeByTenant<T>(
  ws: Workspace,
  rows: readonly T[],
  tenantOf: (row: T) => string,
): T[] {
  return ws.isOem ? [...rows] : rows.filter((r) => tenantOf(r) === ws.tenantId);
}
