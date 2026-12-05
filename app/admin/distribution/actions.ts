"use server";

import { revalidatePath } from "next/cache";

import { requireDalContext } from "@/lib/dal/context";
import {
  createDelivery,
  getMailQuota,
  listMailLogs,
  previewDelivery,
  remindDelivery,
  setDeliveryMode,
  type MailLogRow,
  type QuotaInfo,
} from "@/lib/dal/delivery-writes";
import { listMembers } from "@/lib/dal/members";
import { setPassRate } from "@/lib/dal/tenant-settings";
import { getVideoWatchByDelivery } from "@/lib/dal/video-watch";
import type { VideoWatchRow } from "@/lib/video-watch";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

function cleanGroups(groupIds: unknown): string[] {
  return Array.isArray(groupIds) ? groupIds.filter((g): g is string => typeof g === "string" && UUID.test(g)).slice(0, 50) : [];
}

function refresh() {
  for (const p of ["/admin/distribution", "/admin/dashboard", "/admin/members", "/admin/courses"]) revalidatePath(p);
}

/** 配信画面を開いたとき：選べるグループと今日の残り送信数 */
export async function getDeliveryOptionsAction(): Promise<
  { groups: { id: string; name: string; member_count: number }[]; quota: QuotaInfo } | { error: string }
> {
  const ctx = await requireDalContext();
  if (ctx.isOem || !ctx.db.tenantId) return { error: "配信は各社の管理者が行います" };
  const { groups } = await listMembers(ctx);
  return { groups: groups.map(({ id, name, member_count }) => ({ id, name, member_count })), quota: await getMailQuota(ctx) };
}

export async function previewDeliveryAction(courseSlug: string, groupIds: string[]) {
  if (!SLUG.test(String(courseSlug))) return { error: "教材が見つかりません" };
  return previewDelivery(await requireDalContext(), courseSlug, cleanGroups(groupIds));
}

export async function createDeliveryAction(input: {
  courseSlug: string;
  groupIds: string[];
  dueOn: string;
  autoRemind: boolean;
  learningMode?: "slides" | "video";
}) {
  if (!SLUG.test(String(input?.courseSlug))) return { ok: false as const, error: "教材が見つかりません" };
  const r = await createDelivery(await requireDalContext(), {
    courseSlug: input.courseSlug,
    groupIds: cleanGroups(input.groupIds),
    dueOn: String(input.dueOn ?? ""),
    autoRemind: Boolean(input.autoRemind),
    learningMode: input.learningMode === "video" ? "video" : "slides",
  });
  if (r.ok) refresh();
  return r;
}

export async function remindDeliveryAction(deliveryId: string) {
  if (!UUID.test(String(deliveryId))) return { ok: false as const, error: "配信が見つかりません" };
  const r = await remindDelivery(await requireDalContext(), deliveryId);
  if (r.ok) refresh();
  return r;
}

/** 配信の受講者ごとの動画の視聴の記録（会社の管理者だけ。OEM・見えない配信は null） */
export async function listVideoWatchAction(deliveryId: string): Promise<VideoWatchRow[] | null> {
  if (!UUID.test(String(deliveryId))) return null;
  const r = await getVideoWatchByDelivery(await requireDalContext(), deliveryId);
  return r ? r.rows : null;
}

export async function listMailLogsAction(deliveryId: string): Promise<MailLogRow[]> {
  if (!UUID.test(String(deliveryId))) return [];
  return listMailLogs(await requireDalContext(), deliveryId);
}

/** 確認テストの合格基準（正答率 %）を変える（T11） */
export async function setPassRateAction(rate: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await setPassRate(await requireDalContext(), Number(rate));
  if (r.ok) refresh();
  return r;
}

/** 配信の受講形式（スライド／動画）を変える（V07） */
export async function setDeliveryModeAction(deliveryId: string, mode: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!UUID.test(String(deliveryId)) || (mode !== "slides" && mode !== "video")) return { ok: false, error: "内容が正しくありません" };
  const r = await setDeliveryMode(await requireDalContext(), deliveryId, mode);
  if (r.ok) refresh();
  return r;
}
