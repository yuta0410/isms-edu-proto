/**
 * 操作マニュアル動画（manual/ で作った章ごとの動画）を、だれにどの章まで見せるか。
 * DB・React に依存しない（画面・テストの両方から使う）。判定はサーバー側で行う（app/admin/manual・app/learn/manual）。
 *
 * 立場ごとに見せる章：
 *   - 運営（OEM）       … 全17章
 *   - 会社の管理者      … 第2部・第3部（第6〜17章。第17章 標的型メール訓練は第2部の最後）
 *   - 受講者            … 第3部（第13〜16章）
 *
 * 公開範囲の切り替え（環境変数 MANUAL_VISIBLE_ROLES）：
 *   ナレーションの声（VOICEVOX No.7）の商用利用が確認できるまでは、運営だけに見せる（未設定のときの既定）。
 *   「oem,tenant_admin,learner」のようにカンマ区切りで書くと、その立場にも見せる。運営はいつも含む。
 *   知らない値は無視する（書き間違いで広がらない）。
 */

export const MANUAL_ROLES = ["oem", "tenant_admin", "learner"] as const;
export type ManualRole = (typeof MANUAL_ROLES)[number];

export const MANUAL_ROLE_LABEL: Record<ManualRole, string> = {
  oem: "運営（OEM）",
  tenant_admin: "会社の管理者",
  learner: "受講者",
};

/** 章の番号（ch01 → 1）。形が違えば null */
export function chapterNo(id: string): number | null {
  const m = /^ch(\d{2})$/.exec(id);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 99 ? n : null;
}

/** 立場ごとに見せる章の範囲（番号） */
const RANGE: Record<ManualRole, [number, number]> = {
  oem: [1, 17],
  tenant_admin: [6, 17],
  learner: [13, 16],
};

/** 環境変数の値から、マニュアルを見せる立場の一覧（運営はいつも含む） */
export function visibleRoles(raw: string | undefined | null): ManualRole[] {
  const named = new Set(
    String(raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is ManualRole => (MANUAL_ROLES as readonly string[]).includes(s)),
  );
  named.add("oem");
  return MANUAL_ROLES.filter((r) => named.has(r));
}

/** その立場が、そもそもマニュアルを見られるか（メニューに出すか） */
export function canSeeManual(role: ManualRole, visible: readonly ManualRole[]): boolean {
  return visible.includes(role);
}

/** その立場が、その章を見られるか */
export function canViewChapter(role: ManualRole, chapterId: string, visible: readonly ManualRole[]): boolean {
  if (!canSeeManual(role, visible)) return false;
  const n = chapterNo(chapterId);
  if (n === null) return false;
  const [a, b] = RANGE[role];
  return n >= a && n <= b;
}

/** 章の一覧から、その立場が見られる章だけを残す */
export function chaptersFor<T extends { id: string }>(role: ManualRole, chapters: readonly T[], visible: readonly ManualRole[]): T[] {
  return chapters.filter((c) => canViewChapter(role, c.id, visible));
}

/** R2 の置き場所（本番のバケット isms-edu-prod の manual/） */
export const manualObjectKey = (chapterId: string) => `manual/${chapterId}.mp4`;
