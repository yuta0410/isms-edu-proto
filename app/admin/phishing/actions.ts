"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import { generatePhishingMail, type PhishingDraft } from "@/lib/ai/phishing";
import type { ApiCallRecord } from "@/lib/ai/usage";
import { recordAiCalls } from "@/lib/dal/ai-usage";
import { requireDalContext } from "@/lib/dal/context";
import {
  deleteCampaign,
  phishingAiDenied,
  saveCampaign,
  sendCampaign,
  setReported,
  type SaveInput,
} from "@/lib/dal/phishing";
import { withDbContext } from "@/lib/db";
import { DIFFICULTIES, SENDER_KINDS, type Difficulty, type SenderKind } from "@/lib/phishing/content";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && UUID.test(x)).slice(0, 500) : []);

/** AI の生成の回数の上限（会社の月の回数・同じ人の10分の回数）。環境変数で変えられる */
function limits() {
  const n = (v: string | undefined, d: number) => {
    const x = Number.parseInt(v ?? "", 10);
    return Number.isFinite(x) && x > 0 ? x : d;
  };
  return { monthly: n(process.env.PHISHING_AI_MONTHLY_LIMIT, 50), burst: n(process.env.PHISHING_AI_BURST_LIMIT, 5), burstMinutes: 10 };
}

function refresh(id?: string) {
  revalidatePath("/admin/phishing");
  if (id) revalidatePath(`/admin/phishing/${id}`);
}

/** AI で件名・本文・見分けるポイントを作る（保存も送信もしない。管理者が確かめてから保存する） */
export async function generateMailAction(input: { theme: unknown; difficulty: unknown; senderKind: unknown }): Promise<
  { ok: true; draft: PhishingDraft } | { ok: false; error: string }
> {
  const ctx = await requireDalContext();
  const theme = str(input.theme, 80).trim();
  const difficulty = DIFFICULTIES.find((d) => d.value === input.difficulty)?.value;
  const senderKind = SENDER_KINDS.find((d) => d.value === input.senderKind)?.value;
  if (!theme || !difficulty || !senderKind) return { ok: false, error: "テーマ・難易度・差出人の種類を選んでください" };
  const deny = await phishingAiDenied(ctx, limits());
  if (deny) return { ok: false, error: deny };
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ name: string }>(sql`select display_name as name from public.tenants where id = ${ctx.db.tenantId}`),
  );
  const calls: ApiCallRecord[] = [];
  const out = await generatePhishingMail(
    { theme, difficulty: difficulty as Difficulty, senderKind: senderKind as SenderKind, companyName: rows[0]?.name ?? "当社" },
    { onCall: (c) => calls.push(c) },
  );
  await recordAiCalls(ctx, "phishing_mail", null, calls);
  return out.draft ? { ok: true, draft: out.draft } : { ok: false, error: out.error ?? "作成できませんでした" };
}

export async function saveCampaignAction(input: Record<string, unknown>, id?: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const ctx = await requireDalContext();
  const data: SaveInput = {
    title: str(input.title, 200),
    theme: str(input.theme, 200),
    difficulty: str(input.difficulty, 20),
    senderKind: str(input.senderKind, 20),
    senderName: str(input.senderName, 100),
    subject: str(input.subject, 300),
    body: str(input.body, 5000),
    hints: Array.isArray(input.hints) ? input.hints.map((h) => str(h, 300)).filter((h) => h.trim() !== "").slice(0, 10) : [],
    reportGuide: str(input.reportGuide, 1000),
    source: input.source === "ai" ? "ai" : "manual",
  };
  const r = await saveCampaign(ctx, data, id && UUID.test(id) ? id : undefined);
  if (r.ok) refresh(r.id);
  return r;
}

export async function deleteCampaignAction(id: string): Promise<{ ok: boolean; error?: string }> {
  const ctx = await requireDalContext();
  if (!UUID.test(id)) return { ok: false, error: "訓練が見つかりません" };
  const r = await deleteCampaign(ctx, id);
  if (r.ok) refresh();
  return r;
}

export async function sendCampaignAction(id: string, pick: { groupIds: unknown; memberIds: unknown; noticeConfirmed: unknown }) {
  const ctx = await requireDalContext();
  if (!UUID.test(id)) return { ok: false as const, error: "訓練が見つかりません" };
  const r = await sendCampaign(ctx, id, { groupIds: ids(pick.groupIds), memberIds: ids(pick.memberIds), noticeConfirmed: pick.noticeConfirmed === true });
  refresh(id);
  return r;
}

export async function setReportedAction(campaignId: string, targetId: string, reported: boolean) {
  const ctx = await requireDalContext();
  if (!UUID.test(targetId)) return { ok: false as const, error: "宛先が見つかりません" };
  const r = await setReported(ctx, targetId, reported === true);
  if (UUID.test(campaignId)) refresh(campaignId);
  return r.ok ? { ok: true as const, reportedAt: r.reportedAt?.toISOString() ?? null } : r;
}
