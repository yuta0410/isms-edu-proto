"use server";

import { revalidatePath } from "next/cache";

import { recordAudit } from "@/lib/dal/audit";
import { requireDalContext } from "@/lib/dal/context";
import {
  addMember,
  createGroup,
  deleteGroup,
  importMembersCsv,
  previewMembersCsv,
  renameGroup,
  setMemberActive,
  updateMember,
  type WriteResult,
} from "@/lib/dal/member-writes";
import { issueLearnerLink } from "@/lib/dal/learner-links";
import type { CsvParseResult, MemberInput } from "@/lib/members/csv";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CSV_BYTES = 1_000_000;

function toInput(v: MemberInput): MemberInput {
  return {
    name: String(v?.name ?? ""),
    email: String(v?.email ?? ""),
    department: String(v?.department ?? ""),
    groups: Array.isArray(v?.groups) ? v.groups.map(String).slice(0, 20) : [],
  };
}

async function done(r: WriteResult): Promise<WriteResult> {
  if (r.ok) revalidatePath("/admin/members");
  return r;
}

export async function previewCsvAction(csv: string): Promise<CsvParseResult | { error: string }> {
  if (typeof csv !== "string" || csv.length > MAX_CSV_BYTES) return { error: "ファイルが大きすぎます（1MBまで）" };
  return previewMembersCsv(await requireDalContext(), csv);
}

export async function importCsvAction(csv: string): Promise<WriteResult> {
  if (typeof csv !== "string" || csv.length > MAX_CSV_BYTES) return { ok: false, error: "ファイルが大きすぎます（1MBまで）" };
  const ctx = await requireDalContext();
  const r = await importMembersCsv(ctx, csv);
  if (r.ok) await recordAudit(ctx, { action: "members.import", targetType: "members", metadata: { count: r.count ?? 0 } });
  return done(r);
}

export async function addMemberAction(input: MemberInput): Promise<WriteResult> {
  return done(await addMember(await requireDalContext(), toInput(input)));
}

export async function updateMemberAction(id: string, input: MemberInput): Promise<WriteResult> {
  if (!UUID.test(id)) return { ok: false, error: "対象の受講者が見つかりません" };
  return done(await updateMember(await requireDalContext(), id, toInput(input)));
}

export async function setMemberActiveAction(id: string, active: boolean): Promise<WriteResult> {
  if (!UUID.test(id)) return { ok: false, error: "対象の受講者が見つかりません" };
  return done(await setMemberActive(await requireDalContext(), id, Boolean(active)));
}

export async function createGroupAction(name: string): Promise<WriteResult> {
  return done(await createGroup(await requireDalContext(), String(name ?? "")));
}

export async function renameGroupAction(id: string, name: string): Promise<WriteResult> {
  if (!UUID.test(id)) return { ok: false, error: "対象のグループが見つかりません" };
  return done(await renameGroup(await requireDalContext(), id, String(name ?? "")));
}

export async function deleteGroupAction(id: string): Promise<WriteResult> {
  if (!UUID.test(id)) return { ok: false, error: "対象のグループが見つかりません" };
  return done(await deleteGroup(await requireDalContext(), id));
}

/** 受講者1人の受講リンクを発行する（メールのない職員に渡すため。有効期限は14日） */
export async function issueLearnerLinkAction(
  memberId: string,
): Promise<{ ok: true; url: string; expiresAt: string } | { ok: false; error: string }> {
  if (!UUID.test(memberId)) return { ok: false, error: "対象の受講者が見つかりません" };
  return issueLearnerLink(await requireDalContext(), memberId, null);
}
