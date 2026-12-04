/**
 * 受講者・グループの書き込み（会社の管理者）。権限の最終判断は RLS
 * （tenant_owner / tenant_admin だけが書ける）。ここでは分かりやすいエラーを返すための前確認と、
 * サーバー側での入力の再確認を行う（画面の確認結果は信用しない）。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext, type DbTx } from "@/lib/db";
import {
  ALL_GROUP,
  parseMembersCsv,
  validateMemberInput,
  type CsvParseResult,
  type MemberInput,
} from "@/lib/members/csv";

import type { DalContext } from "./context";

export type WriteResult = { ok: true; count?: number } | { ok: false; error: string };

const EDIT_ROLES = ["tenant_owner", "tenant_admin"];

function denied(ctx: DalContext): string | null {
  if (ctx.isOem || !ctx.db.tenantId) return "受講者の管理は各社の管理者が行います";
  if (!EDIT_ROLES.includes(ctx.admin.role ?? "")) return "閲覧のみの権限では変更できません";
  return null;
}

/** DB のエラーを画面向けの文に（RLS で拒否された場合など） */
function dbError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  if (code === "42501" || /row-level security/.test(msg)) return "この操作を行う権限がありません";
  if (code === "23505") return "同じメールアドレスまたはグループ名がすでにあります";
  if (code === "23503") return "配信などで使われているため変更できません";
  console.error("[member-writes]", e);
  return "保存できませんでした。時間をおいてもう一度お試しください";
}

async function tenantPartner(tx: DbTx): Promise<{ tenantId: string; partnerId: string }> {
  const { rows } = await tx.execute<{ id: string; partner_id: string }>(
    sql`select id, partner_id from public.tenants where id = app.active_tenant_id()`,
  );
  if (!rows[0]) throw Object.assign(new Error("tenant not visible"), { code: "42501" });
  return { tenantId: rows[0].id, partnerId: rows[0].partner_id };
}

async function existingEmails(tx: DbTx, exceptId?: string): Promise<string[]> {
  const { rows } = await tx.execute<{ email: string }>(
    sql`select lower(email) as email from public.members where email is not null and id <> ${exceptId ?? "00000000-0000-0000-0000-000000000000"}`,
  );
  return rows.map((r) => r.email);
}

/** グループ名 → ID。足りないグループは作る（全社員は必ずある前提で、なければ作る） */
async function ensureGroups(tx: DbTx, ids: { tenantId: string; partnerId: string }, names: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set([ALL_GROUP, ...names])];
  for (const name of wanted) {
    await tx.execute(sql`
      insert into public.groups (partner_id, tenant_id, name, kind)
      values (${ids.partnerId}, ${ids.tenantId}, ${name}, ${name === ALL_GROUP ? "all" : "custom"})
      on conflict (tenant_id, name) do nothing`);
  }
  const { rows } = await tx.execute<{ id: string; name: string }>(sql`select id, name from public.groups`);
  return new Map(rows.map((r) => [r.name, r.id]));
}

async function setGroups(
  tx: DbTx,
  ids: { tenantId: string; partnerId: string },
  memberId: string,
  groups: string[],
): Promise<void> {
  const map = await ensureGroups(tx, ids, groups);
  await tx.execute(sql`delete from public.group_members where member_id = ${memberId}`);
  for (const g of [ALL_GROUP, ...groups]) {
    await tx.execute(sql`
      insert into public.group_members (partner_id, tenant_id, group_id, member_id)
      values (${ids.partnerId}, ${ids.tenantId}, ${map.get(g)!}, ${memberId})`);
  }
}

/** CSV の検証だけ（プレビュー用。DB の登録済みメール・グループと突き合わせる） */
export async function previewMembersCsv(ctx: DalContext, csv: string): Promise<CsvParseResult | { error: string }> {
  const no = denied(ctx);
  if (no) return { error: no };
  return withDbContext(ctx.db, async (tx) => {
    const groups = await tx.execute<{ name: string }>(sql`select name from public.groups`);
    return parseMembersCsv(csv, await existingEmails(tx), groups.rows.map((g) => g.name));
  });
}

/** CSV 一括登録。エラーのある行が1つでもあれば何も登録しない */
export async function importMembersCsv(ctx: DalContext, csv: string): Promise<WriteResult> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  try {
    return await withDbContext(ctx.db, async (tx) => {
      const groups = await tx.execute<{ name: string }>(sql`select name from public.groups`);
      const parsed = parseMembersCsv(csv, await existingEmails(tx), groups.rows.map((g) => g.name));
      const bad = parsed.rows.filter((r) => r.errors.length);
      if (parsed.fileErrors.length || bad.length) {
        return { ok: false as const, error: parsed.fileErrors[0] ?? `エラーのある行が ${bad.length} 行あります（${bad[0].line} 行目など）` };
      }
      const ids = await tenantPartner(tx);
      const map = await ensureGroups(tx, ids, parsed.newGroups.concat(parsed.rows.flatMap((r) => r.groups)));
      for (const r of parsed.rows) {
        const { rows } = await tx.execute<{ id: string }>(sql`
          insert into public.members (partner_id, tenant_id, name, email, department, status)
          values (${ids.partnerId}, ${ids.tenantId}, ${r.name}, ${r.email}, ${r.department}, 'invited')
          returning id`);
        for (const g of [ALL_GROUP, ...r.groups]) {
          await tx.execute(sql`
            insert into public.group_members (partner_id, tenant_id, group_id, member_id)
            values (${ids.partnerId}, ${ids.tenantId}, ${map.get(g)!}, ${rows[0].id})`);
        }
      }
      return { ok: true as const, count: parsed.rows.length };
    });
  } catch (e) {
    return { ok: false, error: dbError(e) };
  }
}

export async function addMember(ctx: DalContext, input: MemberInput): Promise<WriteResult> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  try {
    return await withDbContext(ctx.db, async (tx) => {
      const { value, errors } = validateMemberInput(input, await existingEmails(tx));
      if (errors.length) return { ok: false as const, error: errors[0] };
      const ids = await tenantPartner(tx);
      const { rows } = await tx.execute<{ id: string }>(sql`
        insert into public.members (partner_id, tenant_id, name, email, department, status)
        values (${ids.partnerId}, ${ids.tenantId}, ${value.name}, ${value.email}, ${value.department}, 'invited')
        returning id`);
      await setGroups(tx, ids, rows[0].id, value.groups);
      return { ok: true as const };
    });
  } catch (e) {
    return { ok: false, error: dbError(e) };
  }
}

export async function updateMember(ctx: DalContext, id: string, input: MemberInput): Promise<WriteResult> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  try {
    return await withDbContext(ctx.db, async (tx) => {
      const { value, errors } = validateMemberInput(input, await existingEmails(tx, id));
      if (errors.length) return { ok: false as const, error: errors[0] };
      const res = await tx.execute(sql`
        update public.members set name = ${value.name}, email = ${value.email}, department = ${value.department}
         where id = ${id}`);
      if (!res.rowCount) return { ok: false as const, error: "対象の受講者が見つかりません" };
      await setGroups(tx, await tenantPartner(tx), id, value.groups);
      return { ok: true as const };
    });
  } catch (e) {
    return { ok: false, error: dbError(e) };
  }
}

/** 無効化／有効に戻す。戻すときは、一度でもアクセスした人は「有効」、まだの人は「招待中」 */
export async function setMemberActive(ctx: DalContext, id: string, active: boolean): Promise<WriteResult> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  try {
    const res = await withDbContext(ctx.db, (tx) =>
      tx.execute(sql`
        update public.members
           set status = case when ${active} then (case when last_access_at is null then 'invited' else 'active' end)
                             else 'inactive' end
         where id = ${id}`),
    );
    return res.rowCount ? { ok: true } : { ok: false, error: "対象の受講者が見つかりません" };
  } catch (e) {
    return { ok: false, error: dbError(e) };
  }
}

export async function createGroup(ctx: DalContext, name: string): Promise<WriteResult> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  const n = name.trim();
  if (!n || n.length > 50) return { ok: false, error: "グループ名は1〜50文字で入力してください" };
  if (n === ALL_GROUP) return { ok: false, error: "「全社員」は最初からあります" };
  try {
    return await withDbContext(ctx.db, async (tx) => {
      const ids = await tenantPartner(tx);
      await tx.execute(sql`insert into public.groups (partner_id, tenant_id, name, kind)
                           values (${ids.partnerId}, ${ids.tenantId}, ${n}, 'custom')`);
      return { ok: true as const };
    });
  } catch (e) {
    return { ok: false, error: dbError(e) };
  }
}

export async function renameGroup(ctx: DalContext, id: string, name: string): Promise<WriteResult> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  const n = name.trim();
  if (!n || n.length > 50) return { ok: false, error: "グループ名は1〜50文字で入力してください" };
  try {
    const res = await withDbContext(ctx.db, (tx) =>
      tx.execute(sql`update public.groups set name = ${n} where id = ${id} and kind = 'custom'`),
    );
    return res.rowCount ? { ok: true } : { ok: false, error: "「全社員」は名前を変えられません" };
  } catch (e) {
    return { ok: false, error: dbError(e) };
  }
}

/** グループの削除（追加グループだけ。配信の対象になっているグループは消せない） */
export async function deleteGroup(ctx: DalContext, id: string): Promise<WriteResult> {
  const no = denied(ctx);
  if (no) return { ok: false, error: no };
  try {
    return await withDbContext(ctx.db, async (tx) => {
      const used = await tx.execute(sql`select 1 from public.delivery_targets where group_id = ${id} limit 1`);
      if (used.rowCount) return { ok: false as const, error: "配信の対象になっているため削除できません" };
      const res = await tx.execute(sql`delete from public.groups where id = ${id} and kind = 'custom'`);
      return res.rowCount ? { ok: true as const } : { ok: false as const, error: "「全社員」は削除できません" };
    });
  } catch (e) {
    return { ok: false, error: dbError(e) };
  }
}
