/**
 * 社内規定（T13）。RLS により、会社の管理者には自社の規定、OEM には共有を許可された規定だけが返る。
 * 書き換え（登録・確認・共有の切り替え・削除）も RLS が「自社の編集権限のある管理者」だけに許す。
 *
 * 流れ：PDF を登録（extracting）→ AI が抽出（review、ルールは pending）→ 管理者が確認・修正して有効化
 * （規定は active、使うルールは active・使わないルールは disabled）。
 * 教材生成に使うのは「有効な規定の、有効なルール」だけ（getActivePolicyRules）。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext } from "@/lib/db";

import type { DalContext } from "./context";
import { getMyPlanUsageTx, planDenied } from "./plans";

export type PolicyStatus = "extracting" | "review" | "active" | "failed";

export interface PolicyRuleRow {
  id: string;
  category: string;
  value: string;
  articleRef: string;
  sourceExcerpt: string;
  status: "pending" | "active" | "disabled";
}

export interface PolicyListItem {
  id: string;
  company: string;
  title: string;
  fileName: string;
  uploadedAt: string;
  status: PolicyStatus;
  sharedWithPartner: boolean;
  /** 有効なルール（一覧の「詳細」で見せる） */
  activeRules: { category: string; value: string; articleRef: string }[];
  pendingCount: number;
}

export interface PolicyReview {
  id: string;
  title: string;
  fileName: string;
  status: PolicyStatus;
  hasText: boolean;
  rules: (PolicyRuleRow & { excerptFound: boolean | null })[];
}

/** 解析中のまま10分たったものは、処理が途中で止まったとみなして「失敗」と表示する */
const STALE_EXTRACTING = sql`interval '10 minutes'`;

export async function listPolicies(ctx: DalContext): Promise<PolicyListItem[]> {
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{
      id: string;
      company: string;
      title: string;
      file_name: string;
      uploaded_at: string;
      status: string;
      stale: boolean;
      shared_with_partner: boolean;
      active_rules: { category: string; value: string; article_ref: string | null }[] | null;
      pending_count: number;
    }>(sql`
      select p.id, t.display_name as company, p.title, p.file_name, p.status, p.shared_with_partner,
             (p.status = 'extracting' and p.uploaded_at < now() - ${STALE_EXTRACTING}) as stale,
             to_char(p.uploaded_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI') as uploaded_at,
             (select json_agg(json_build_object('category', r.category, 'value', r.value, 'article_ref', r.article_ref) order by r.position)
                from public.policy_rules r where r.policy_id = p.id and r.status = 'active') as active_rules,
             (select count(*)::int from public.policy_rules r where r.policy_id = p.id and r.status = 'pending') as pending_count
        from public.policies p join public.tenants t on t.id = p.tenant_id
       where p.status <> 'archived'
       order by p.uploaded_at desc`);
    return rows.map((r) => ({
      id: r.id,
      company: r.company,
      title: r.title,
      fileName: r.file_name,
      uploadedAt: r.uploaded_at,
      status: (r.stale ? "failed" : r.status === "uploaded" ? "extracting" : r.status) as PolicyStatus,
      sharedWithPartner: r.shared_with_partner,
      activeRules: (r.active_rules ?? []).map((x) => ({ category: x.category, value: x.value, articleRef: x.article_ref ?? "" })),
      pendingCount: r.pending_count,
    }));
  });
}

/**
 * 登録の回数の制限（AI の費用を抑えるため）。月の件数は契約プランの「社内規定の読み取り」の上限（0015。
 * DB のトリガーでも確かめる）、短時間の回数は人ごと
 */
export function policyUploadLimits(env: NodeJS.ProcessEnv = process.env) {
  const n = (v: string | undefined, d: number) => {
    const x = Number.parseInt(v ?? "", 10);
    return Number.isFinite(x) && x >= 1 ? x : d;
  };
  return { burst: n(env.POLICY_BURST_LIMIT, 3), burstMinutes: 10 };
}

export type CreatePolicyResult =
  | { ok: true; id: string }
  | { ok: false; status: number; error: string };

/** 規定を「解析中」で登録する。同じファイル（ハッシュ値が同じ）が登録済みなら断る */
export async function createPolicy(
  ctx: DalContext,
  input: { title: string; fileName: string; sha256: string },
): Promise<CreatePolicyResult> {
  const limits = policyUploadLimits();
  // 契約プランの確認は DB のトリガー（0015）でも行う。断られたら、その理由を返す
  try {
    return await withDbContext(ctx.db, async (tx) => {
    const plan = await getMyPlanUsageTx(tx);
    const denied = planDenied(plan, "policy_extract", "社内規定の読み取り");
    if (denied) return { ok: false, status: 403, error: denied };
    const monthly = plan?.features.find((f) => f.feature === "policy_extract")?.monthlyLimit ?? null;
    const { rows: counts } = await tx.execute<{ month: number; burst: number; dup: number }>(sql`
      select
        (select count(*)::int from public.policies
          where uploaded_at >= date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo') as month,
        (select count(*)::int from public.policies
          where uploaded_by = ${ctx.db.userId} and uploaded_at > now() - make_interval(mins => ${limits.burstMinutes})) as burst,
        (select count(*)::int from public.policies where file_sha256 = ${input.sha256} and status <> 'archived') as dup`);
    const c = counts[0];
    if (c.dup > 0) return { ok: false, status: 409, error: "同じファイルがすでに登録されています" };
    if (monthly !== null && c.month >= monthly) {
      return { ok: false, status: 429, error: `今月の規定の登録は上限（${monthly}件）に達しました` };
    }
    if (c.burst >= limits.burst) {
      return { ok: false, status: 429, error: `短時間に続けて登録されています。${limits.burstMinutes}分ほど待ってからお試しください` };
    }
    const { rows } = await tx.execute<{ id: string }>(sql`
      insert into public.policies (partner_id, tenant_id, title, file_name, file_sha256, status, uploaded_by)
      select t.partner_id, t.id, ${input.title}, ${input.fileName}, ${input.sha256}, 'extracting', ${ctx.db.userId}
        from public.tenants t where t.id = app.active_tenant_id()
      returning id`);
    if (rows.length === 0) return { ok: false, status: 403, error: "規定を登録する権限がありません" };
    return { ok: true, id: rows[0].id };
    });
  } catch (e) {
    const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
    const code = err?.cause?.code ?? err?.code;
    const message = err?.cause?.message ?? err?.message;
    if (code === "P0001" && message) return { ok: false, status: 429, error: message };
    if (code === "42501" && message) return { ok: false, status: 403, error: message };
    throw e;
  }
}

/** 抽出結果を保存する。ルールはすべて「確認待ち」（教材生成には使わない） */
export async function saveExtraction(
  ctx: DalContext,
  id: string,
  result: { title: string; text: string | null; rules: { category: string; value: string; articleRef: string; sourceExcerpt: string }[] },
): Promise<void> {
  await withDbContext(ctx.db, async (tx) => {
    await tx.execute(sql`
      update public.policies
         set status = 'review', extracted_text = ${result.text},
             title = coalesce(nullif(${result.title}, ''), title), updated_at = now()
       where id = ${id}`);
    let i = 0;
    for (const r of result.rules) {
      i++;
      await tx.execute(sql`
        insert into public.policy_rules (partner_id, tenant_id, policy_id, position, category, value, article_ref, source_excerpt, status)
        select p.partner_id, p.tenant_id, p.id, ${i}, ${r.category}, ${r.value}, ${r.articleRef || null}, ${r.sourceExcerpt || null}, 'pending'
          from public.policies p where p.id = ${id}`);
    }
  });
}

export async function failExtraction(ctx: DalContext, id: string, text: string | null): Promise<void> {
  await withDbContext(ctx.db, (tx) =>
    tx.execute(sql`update public.policies set status = 'failed', extracted_text = ${text}, updated_at = now() where id = ${id}`),
  );
}

/** 空白の違いを無視して、抽出元の条文が本文にあるか */
function normalize(s: string): string {
  return s.replace(/[\s\u3000]+/g, "");
}

export async function getPolicyReview(ctx: DalContext, id: string): Promise<PolicyReview | null> {
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{ id: string; title: string; file_name: string; status: string; extracted_text: string | null }>(
      sql`select id, title, file_name, status, extracted_text from public.policies where id = ${id} and status <> 'archived'`,
    );
    if (rows.length === 0) return null;
    const p = rows[0];
    const { rows: rules } = await tx.execute<{
      id: string; category: string; value: string; article_ref: string | null; source_excerpt: string | null; status: PolicyRuleRow["status"];
    }>(sql`select id, category, value, article_ref, source_excerpt, status from public.policy_rules
            where policy_id = ${id} order by position, created_at`);
    const body = p.extracted_text ? normalize(p.extracted_text) : null;
    return {
      id: p.id,
      title: p.title,
      fileName: p.file_name,
      status: (p.status === "uploaded" ? "extracting" : p.status) as PolicyStatus,
      hasText: Boolean(p.extracted_text),
      rules: rules.map((r) => ({
        id: r.id,
        category: r.category,
        value: r.value,
        articleRef: r.article_ref ?? "",
        sourceExcerpt: r.source_excerpt ?? "",
        status: r.status,
        excerptFound: body && r.source_excerpt ? body.includes(normalize(r.source_excerpt)) : null,
      })),
    };
  });
}

export interface ReviewedRule {
  id: string | null;
  category: string;
  value: string;
  articleRef: string;
  sourceExcerpt: string;
  enabled: boolean;
}

/**
 * 確認・修正の保存。activate なら規定を有効にする（使うルールは active、外したルールは disabled）。
 * 有効化しない保存では、規定が有効なら使うルールは active、まだ確認中なら pending のまま。
 * 一覧から消したルールは削除する（確認前の抽出結果のため、記録として残す必要はない）
 */
export async function saveReview(
  ctx: DalContext,
  id: string,
  input: { title: string; rules: ReviewedRule[]; activate: boolean },
): Promise<{ ok: boolean; error?: string }> {
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{ status: string }>(
      sql`select status from public.policies where id = ${id} and status in ('review', 'active') for update`,
    );
    if (rows.length === 0) return { ok: false, error: "この規定は確認できる状態ではありません" };
    const nowActive = input.activate || rows[0].status === "active";
    const enabledStatus = nowActive ? "active" : "pending";
    const keep = input.rules.filter((r) => r.id).map((r) => r.id as string);
    await tx.execute(
      keep.length > 0
        ? sql`delete from public.policy_rules where policy_id = ${id} and id not in (${sql.join(keep.map((k) => sql`${k}::uuid`), sql`, `)})`
        : sql`delete from public.policy_rules where policy_id = ${id}`,
    );
    let i = 0;
    for (const r of input.rules) {
      i++;
      const st = r.enabled ? enabledStatus : "disabled";
      if (r.id) {
        const res = await tx.execute(sql`
          update public.policy_rules
             set position = ${i}, category = ${r.category}, value = ${r.value}, article_ref = ${r.articleRef || null},
                 source_excerpt = ${r.sourceExcerpt || null}, status = ${st},
                 reviewed_by = ${ctx.db.userId}, reviewed_at = now(), updated_at = now()
           where id = ${r.id} and policy_id = ${id}`);
        if ((res.rowCount ?? 0) !== 1) return { ok: false, error: "ルールを保存できませんでした（権限がない可能性があります）" };
      } else {
        await tx.execute(sql`
          insert into public.policy_rules (partner_id, tenant_id, policy_id, position, category, value, article_ref, source_excerpt,
                                           status, reviewed_by, reviewed_at)
          select p.partner_id, p.tenant_id, p.id, ${i}, ${r.category}, ${r.value}, ${r.articleRef || null}, ${r.sourceExcerpt || null},
                 ${st}, ${ctx.db.userId}, now()
            from public.policies p where p.id = ${id}`);
      }
    }
    const res = await tx.execute(sql`
      update public.policies
         set title = ${input.title}, updated_at = now(),
             status = ${nowActive ? "active" : "review"},
             activated_at = case when ${input.activate} and status <> 'active' then now() else activated_at end
       where id = ${id}`);
    if ((res.rowCount ?? 0) !== 1) return { ok: false, error: "保存する権限がありません" };
    return { ok: true };
  });
}

/** 有効化を取り消して確認中に戻す（教材生成に使われなくなる） */
export async function deactivatePolicy(ctx: DalContext, id: string): Promise<number> {
  return withDbContext(ctx.db, async (tx) => {
    const res = await tx.execute(
      sql`update public.policies set status = 'review', activated_at = null, updated_at = now() where id = ${id} and status = 'active'`,
    );
    if ((res.rowCount ?? 0) === 1) {
      await tx.execute(sql`update public.policy_rules set status = 'pending', updated_at = now() where policy_id = ${id} and status = 'active'`);
    }
    return res.rowCount ?? 0;
  });
}

/** 共有の切り替え。更新できた行数を返す（権限がなければ RLS で0） */
export async function setPolicyShared(ctx: DalContext, id: string, shared: boolean): Promise<number> {
  const res = await withDbContext(ctx.db, (tx) =>
    tx.execute(sql`update public.policies set shared_with_partner = ${shared}, updated_at = now()
                    where id = ${id}`),
  );
  return res.rowCount ?? 0;
}

/** 削除（証跡のため行は残し、状態を archived にする。教材生成にも使われなくなる） */
export async function archivePolicy(ctx: DalContext, id: string): Promise<number> {
  const res = await withDbContext(ctx.db, (tx) =>
    tx.execute(sql`update public.policies set status = 'archived', updated_at = now() where id = ${id}`),
  );
  return res.rowCount ?? 0;
}

export interface ActivePolicyRule {
  id: string;
  policyId: string;
  policyTitle: string;
  category: string;
  value: string;
  articleRef: string;
  sourceExcerpt: string;
}

/** 教材生成に使うルール：自社の「有効な規定」の「有効なルール」だけ。OEM（会社を指定しない）では使わない */
export async function getActivePolicyRules(ctx: DalContext): Promise<ActivePolicyRule[]> {
  if (ctx.isOem || !ctx.db.tenantId) return [];
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{
      id: string; policy_id: string; policy_title: string; category: string; value: string; article_ref: string | null; source_excerpt: string | null;
    }>(sql`
      select r.id, r.policy_id, p.title as policy_title, r.category, r.value, r.article_ref, r.source_excerpt
        from public.policy_rules r join public.policies p on p.id = r.policy_id
       where p.tenant_id = app.active_tenant_id() and p.status = 'active' and r.status = 'active'
       order by p.activated_at, r.position
       limit 40`);
    return rows.map((r) => ({
      id: r.id,
      policyId: r.policy_id,
      policyTitle: r.policy_title,
      category: r.category,
      value: r.value,
      articleRef: r.article_ref ?? "",
      sourceExcerpt: r.source_excerpt ?? "",
    }));
  });
}
