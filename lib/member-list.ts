/**
 * 受講者管理の一覧の並びと通知（画面 components/admin/members-view.tsx から使う。DB・React に依存しない）
 * - 無効にした・有効に戻した行は、その場に残す（サーバーは無効の人を下に並べるが、画面では最初に表示した順を保つ）
 * - 新しく追加された人は末尾（サーバーの並びのまま）
 */
export function keepOrder<T extends { id: string }>(rows: readonly T[], order: readonly string[]): T[] {
  const pos = new Map(order.map((id, i) => [id, i]));
  const at = (r: T) => pos.get(r.id) ?? Number.MAX_SAFE_INTEGER;
  return [...rows].sort((a, b) => at(a) - at(b));
}

/** 「無効にする」「有効に戻す」のあとのページ内の通知 */
export function memberActiveNotice(name: string, nowActive: boolean): string {
  return nowActive ? `${name}さんを有効に戻しました` : `${name}さんを無効にしました`;
}
