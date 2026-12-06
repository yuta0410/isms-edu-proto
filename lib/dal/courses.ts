/**
 * 教材ライブラリと、教材の保存・承認・版の管理（T14）。
 * RLS により、会社の管理者には標準教材・自社版・自社向けの監修教材だけ、
 * OEM には標準教材と担当パートナーの教材（各社版を含む）が返る。
 *
 * 状態：生成 → 編集（下書きの版）→ 承認（承認済みの版。courses.current_version_id）→ 配信。
 * 改訂は新しい版（version_no + 1）を下書きで作り、承認すると前の版は「廃止」になる。
 * 旧版の配信・受講記録は旧版に紐づいたまま残る（承認済みの版の中身は DB のトリガーで変えられない）。
 * 標準教材：運営（OEM のパートナーの管理者）が教材スタジオで下書きを作り、「各社に提供」する（0019・0021。版は承認済みになる）。
 * 提供した教材は各社の教材ライブラリに「未承認（運営提供）」で並び、各社の管理者が会社ごとに「承認」すると配信できる
 * （tenant_course_approvals。追記のみ）。提供の取り消し（courses.withdrawn_at）で、未承認の会社の一覧からは下がる。
 * 提供前の下書きは各社からは見えない（RLS）。監修の印（監修前・監修済み）はこれまでどおり運営のスクリプトだけが付ける。
 */
import "server-only";

import { randomBytes } from "node:crypto";

import { sql } from "drizzle-orm";

import { withDbContext, type DbTx } from "@/lib/db";
import { deckSha256 } from "@/lib/deck-hash";
import { toSources } from "@/lib/sources";
import type { QuizCategory, SlideDeck, SlideLayout, SlideSection } from "@/lib/types";

import type { DalContext } from "./context";

export interface CourseRow {
  courseId: string;
  slug: string;
  title: string;
  scope: "standard" | "partner" | "tenant";
  estimatedMinutes: number;
  slideCount: number;
  /** 自社版のとき、その会社の slug（OEM の表示用） */
  tenantSlug: string | null;
  distributedTo: string[];
  /** 承認済みの最新版（なければ null＝配信できない） */
  current: { versionId: string; versionNo: number; supervision: "unsupervised" | "supervised"; approvedAt: string | null } | null;
  /** 承認待ちの下書きの版 */
  draft: { versionId: string; versionNo: number } | null;
  /** 元にした教材の名前（標準教材＋自社規定の差し込みで作ったとき） */
  sourceTitle: string | null;
  /** 動画のある版のうち最も新しい版の番号（見える動画だけ。今の版より古ければ「内容が古い」） */
  videoVersionNo: number | null;
  /** 標準教材：運営が提供中か（提供を取り消すと false） */
  provided: boolean;
  /** 標準教材：この会社が承認した最も新しい版（会社の管理者の画面。OEM では null） */
  approval: { versionId: string; versionNo: number; approvedAt: string; approvedBy: string } | null;
  /** 標準教材：今の版を承認した会社の数（OEM の画面） */
  approvedTenants: number;
  /** 配信できるか（承認済みの版がある。標準教材は、この会社が今の版を承認している） */
  deliverable: boolean;
}

export async function listCourses(ctx: DalContext): Promise<CourseRow[]> {
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{
      course_id: string;
      slug: string;
      title: string;
      scope: CourseRow["scope"];
      estimated_minutes: number;
      slide_count: number;
      tenant_slug: string | null;
      distributed_to: string[] | null;
      cur_id: string | null;
      cur_no: number | null;
      cur_supervision: "unsupervised" | "supervised" | null;
      cur_approved_at: string | null;
      draft_id: string | null;
      draft_no: number | null;
      source_title: string | null;
      video_version_no: number | null;
      withdrawn: boolean;
      ap_version_id: string | null;
      ap_version_no: number | null;
      ap_at: string | null;
      ap_by: string | null;
      approved_tenants: number;
    }>(sql`
      select c.id as course_id, c.slug, c.title, c.scope, c.estimated_minutes, t.slug as tenant_slug,
             (select count(*) from public.slides s
               where s.course_version_id = coalesce(c.current_version_id, d.id))::int as slide_count,
             (select array_agg(distinct dt.slug order by dt.slug)
                from public.course_versions v
                join public.deliveries dl on dl.course_version_id = v.id and dl.status in ('scheduled', 'active')
                join public.tenants dt on dt.id = dl.tenant_id
               where v.course_id = c.id) as distributed_to,
             cv.id as cur_id, cv.version_no as cur_no, cv.supervision as cur_supervision,
             to_char(cv.approved_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD') as cur_approved_at,
             d.id as draft_id, d.version_no as draft_no,
             src.title as source_title,
             (select max(vv.version_no) from public.course_videos x
                join public.course_versions vv on vv.id = x.course_version_id
               where vv.course_id = c.id) as video_version_no,
             c.withdrawn_at is not null as withdrawn,
             ap.course_version_id as ap_version_id, ap.version_no as ap_version_no,
             to_char(ap.approved_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI') as ap_at, ap.approved_by_label as ap_by,
             (select count(distinct a.tenant_id) from public.tenant_course_approvals a
               where a.course_version_id = c.current_version_id)::int as approved_tenants
        from public.courses c
        left join public.tenants t on t.id = c.tenant_id
        left join public.course_versions cv on cv.id = c.current_version_id
        left join lateral (select v.id, v.version_no from public.course_versions v
                            where v.course_id = c.id and v.status = 'draft' and c.scope in ('tenant', 'standard')
                            order by v.version_no desc limit 1) d on true
        left join public.courses src on src.id = c.source_course_id
        -- この会社が承認した最も新しい版（RLS で自社の承認だけが見える。OEM では使わない）
        left join lateral (select a.course_version_id, av.version_no, a.approved_at, a.approved_by_label
                             from public.tenant_course_approvals a join public.course_versions av on av.id = a.course_version_id
                            where a.course_id = c.id and a.tenant_id = app.active_tenant_id()
                            order by av.version_no desc limit 1) ap on c.scope = 'standard'
       where c.archived_at is null
         -- 標準教材の下書き（まだ一度も承認されていないもの）は、運営（OEM の管理者）にだけ見える（RLS。0019）
       order by c.scope = 'tenant' desc, c.updated_at desc, c.title`),
  );
  return rows.map((r) => ({
    courseId: r.course_id,
    slug: r.slug,
    title: r.title,
    scope: r.scope,
    estimatedMinutes: r.estimated_minutes,
    slideCount: r.slide_count,
    tenantSlug: r.tenant_slug,
    distributedTo: r.distributed_to ?? [],
    current: r.cur_id
      ? { versionId: r.cur_id, versionNo: r.cur_no ?? 1, supervision: r.cur_supervision ?? "unsupervised", approvedAt: r.cur_approved_at }
      : null,
    draft: r.draft_id ? { versionId: r.draft_id, versionNo: r.draft_no ?? 1 } : null,
    sourceTitle: r.source_title,
    videoVersionNo: r.video_version_no,
    provided: r.scope === "standard" ? !!r.cur_id && !r.withdrawn : true,
    approval:
      r.ap_version_id && !ctx.isOem
        ? { versionId: r.ap_version_id, versionNo: r.ap_version_no ?? 1, approvedAt: r.ap_at ?? "", approvedBy: r.ap_by ?? "—" }
        : null,
    approvedTenants: r.approved_tenants,
    deliverable: !ctx.isOem && !!r.cur_id && (r.scope !== "standard" || r.ap_version_id === r.cur_id),
  }));
}

function toStrings(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
}

export interface VersionInfo {
  versionId: string;
  courseId: string;
  courseSlug: string;
  scope: CourseRow["scope"];
  versionNo: number;
  status: "draft" | "approved" | "retired";
  supervision: "unsupervised" | "supervised";
  /** 作るときに選んだもの（video・both なら承認したときに動画の書き出しを依頼する） */
  outputKind: OutputKind;
  deck: SlideDeck;
}

export type OutputKind = "slides" | "video" | "both";

/** 版の中身（スライドとクイズ）を教材の形で読む。正解・解説も含む（管理者用） */
export async function getVersion(ctx: DalContext, versionId: string): Promise<VersionInfo | null> {
  return withDbContext(ctx.db, (tx) => readVersion(tx, versionId));
}

async function readVersion(tx: DbTx, versionId: string): Promise<VersionInfo | null> {
  const { rows } = await tx.execute<{
    id: string; course_id: string; slug: string; scope: CourseRow["scope"]; version_no: number;
    status: VersionInfo["status"]; supervision: VersionInfo["supervision"]; output_kind: OutputKind;
    title: string; description: string; keyword: string; estimated_minutes: number;
  }>(sql`
    select v.id, v.course_id, c.slug, c.scope, v.version_no, v.status, v.supervision, v.output_kind,
           c.title, c.description, c.keyword, c.estimated_minutes
      from public.course_versions v join public.courses c on c.id = v.course_id
     where v.id = ${versionId}`);
  const v = rows[0];
  if (!v) return null;
  const slides = await tx.execute<{
    title: string; bullets: string[]; narration: string; layout: string | null; visual: unknown;
    emphasis: unknown; sources: unknown; section: string | null;
  }>(sql`select title, bullets, narration, layout, visual, emphasis, sources, section
           from public.slides where course_version_id = ${versionId} order by position`);
  const quiz = await tx.execute<{
    question: string; options: string[]; answer_index: number; explanation: string | null;
    option_explanations: string[] | null; category: string | null;
  }>(sql`select question, options, answer_index, explanation, option_explanations, category
           from public.quizzes where course_version_id = ${versionId} order by position`);
  return {
    versionId: v.id,
    courseId: v.course_id,
    courseSlug: v.slug,
    scope: v.scope,
    versionNo: v.version_no,
    status: v.status,
    supervision: v.supervision,
    outputKind: v.output_kind ?? "slides",
    deck: {
      keyword: v.keyword || v.title,
      title: v.title,
      description: v.description,
      estimated_minutes: v.estimated_minutes,
      slides: slides.rows.map((s) => ({
        title: s.title,
        bullets: s.bullets ?? [],
        narration: s.narration,
        ...(s.layout ? { layout: s.layout as SlideLayout } : {}),
        ...(typeof s.visual === "string" ? { visual: s.visual } : {}),
        ...(toStrings(s.emphasis) ? { emphasis: toStrings(s.emphasis) } : {}),
        ...(s.section ? { section: s.section as SlideSection } : {}),
        sources: toSources(s.sources),
      })),
      quiz: quiz.rows.map((q) => ({
        question: q.question,
        options: q.options,
        answer_index: q.answer_index,
        ...(q.explanation ? { explanation: q.explanation } : {}),
        ...(q.option_explanations ? { option_explanations: q.option_explanations } : {}),
        ...(q.category ? { category: q.category as QuizCategory } : {}),
      })),
    },
  };
}


/** 文字列の配列を text[] として渡す（drizzle の sql は配列をそのまま渡すと値の並びに展開するため、JSON で渡して変換する） */
function textArray(v: string[]) {
  return sql`array(select jsonb_array_elements_text(${JSON.stringify(v)}::jsonb))`;
}

async function writeContent(tx: DbTx, versionId: string, deck: SlideDeck) {
  await tx.execute(sql`delete from public.slides where course_version_id = ${versionId}`);
  await tx.execute(sql`delete from public.quizzes where course_version_id = ${versionId}`);
  let i = 0;
  for (const s of deck.slides) {
    i++;
    await tx.execute(sql`
      insert into public.slides (course_version_id, position, title, bullets, narration, layout, visual, emphasis, sources, section)
      values (${versionId}, ${i}, ${s.title}, ${textArray(s.bullets)}, ${s.narration}, ${s.layout ?? null},
              ${s.visual ? JSON.stringify(s.visual) : null}::jsonb, ${s.emphasis ? JSON.stringify(s.emphasis) : null}::jsonb,
              ${JSON.stringify(s.sources ?? [])}::jsonb, ${s.section ?? null})`);
  }
  i = 0;
  for (const q of deck.quiz) {
    i++;
    await tx.execute(sql`
      insert into public.quizzes (course_version_id, position, question, options, answer_index, explanation, option_explanations, category)
      values (${versionId}, ${i}, ${q.question}, ${textArray(q.options)}, ${q.answer_index}, ${q.explanation ?? null},
              ${q.option_explanations ? textArray(q.option_explanations) : sql`null`}, ${q.category ?? null})`);
  }
}

export type SaveDraftResult = { ok: true; courseId: string; versionId: string; versionNo: number } | { ok: false; error: string };

/**
 * 下書きとして保存する。
 * 会社の管理者は自社の教材、運営（OEM の管理者）は標準教材（全社共通。承認するまで各社からは見えない）。
 * - courseId なし：教材を新しく作り、版1の下書きにする（sourceVersionId があれば、その教材を元にした系譜を残す。会社の管理者だけ）
 * - courseId あり：下書きの版があれば中身を置き換え、なければ次の版の下書きを作る（改訂）
 */
export async function saveDraft(
  ctx: DalContext,
  input: {
    courseId: string | null; deck: SlideDeck; sourceVersionId?: string | null; generatedBy: "ai" | "manual"; changeNote: string; appliedPolicyId?: string | null;
    /** 作るときに選んだもの（省くと下書きの今の値のまま。新しい版はスライド） */
    outputKind?: OutputKind;
  },
): Promise<SaveDraftResult> {
  const standard = ctx.isOem;
  if (!standard && !ctx.db.tenantId) return { ok: false, error: "教材を保存する権限がありません" };
  const d = input.deck;
  const title = (d.title || d.keyword).trim().slice(0, 100);
  const minutes = Math.min(Math.max(Math.round(d.estimated_minutes ?? 10), 1), 180);
  try {
    return await withDbContext(ctx.db, async (tx) => {
      let courseId = input.courseId;
      if (!courseId && standard) {
        const { rows } = await tx.execute<{ id: string }>(sql`
          insert into public.courses (scope, partner_id, tenant_id, slug, title, description, keyword, estimated_minutes, created_by)
          values ('standard', null, null, ${`s-${randomBytes(5).toString("hex")}`}, ${title}, ${d.description ?? ""}, ${d.keyword}, ${minutes}, ${ctx.db.userId})
          returning id`);
        courseId = rows[0].id;
      } else if (!courseId) {
        let sourceCourse: string | null = null;
        if (input.sourceVersionId) {
          const { rows } = await tx.execute<{ course_id: string }>(
            sql`select course_id from public.course_versions where id = ${input.sourceVersionId} and status = 'approved'`);
          sourceCourse = rows[0]?.course_id ?? null;
          if (!sourceCourse) return { ok: false as const, error: "元にした教材が見つかりません" };
        }
        const slug = `c-${randomBytes(5).toString("hex")}`;
        const { rows } = await tx.execute<{ id: string }>(sql`
          insert into public.courses (scope, partner_id, tenant_id, slug, title, description, keyword, estimated_minutes,
                                      source_course_id, source_version_id, created_by)
          select 'tenant', t.partner_id, t.id, ${slug}, ${title}, ${d.description ?? ""}, ${d.keyword}, ${minutes},
                 ${sourceCourse}, ${input.sourceVersionId ?? null}, ${ctx.db.userId}
            from public.tenants t where t.id = app.active_tenant_id()
          returning id`);
        if (!rows[0]) return { ok: false as const, error: "教材を保存する権限がありません" };
        courseId = rows[0].id;
      }
      const { rows: own } = await tx.execute<{ id: string; current_version_id: string | null }>(
        standard
          ? sql`select id, current_version_id from public.courses where id = ${courseId} and scope = 'standard' and partner_id is null and tenant_id is null and archived_at is null`
          : sql`select id, current_version_id from public.courses where id = ${courseId} and scope = 'tenant' and tenant_id = app.active_tenant_id()`);
      if (!own[0]) {
        return { ok: false as const, error: standard ? "この教材は改訂できません（標準教材だけ改訂できます）" : "この教材は改訂できません（自社の教材だけ改訂できます）" };
      }
      // 標準教材で一度も承認していないものは、題名・説明も下書きに合わせる（承認済みのものは承認のときに合わせる）
      if (standard && !own[0].current_version_id) {
        await tx.execute(sql`update public.courses set title = ${title}, description = ${d.description ?? ""}, keyword = ${d.keyword},
                               estimated_minutes = ${minutes}, updated_at = now() where id = ${courseId}`);
      }
      const { rows: drafts } = await tx.execute<{ id: string; version_no: number }>(
        sql`select id, version_no from public.course_versions where course_id = ${courseId} and status = 'draft' order by version_no desc limit 1`);
      let versionId: string;
      let versionNo: number;
      if (drafts[0]) {
        versionId = drafts[0].id;
        versionNo = drafts[0].version_no;
        await tx.execute(sql`update public.course_versions set change_note = ${input.changeNote}, generated_by = ${input.generatedBy},
                               applied_policy_id = coalesce(${input.appliedPolicyId ?? null}::uuid, applied_policy_id),
                               output_kind = coalesce(${input.outputKind ?? null}, output_kind)
                              where id = ${versionId}`);
      } else {
        const { rows } = await tx.execute<{ id: string; version_no: number }>(sql`
          insert into public.course_versions (course_id, version_no, status, change_note, generated_by, applied_policy_id, created_by, output_kind)
          select ${courseId}, coalesce(max(version_no), 0) + 1, 'draft', ${input.changeNote}, ${input.generatedBy},
                 ${input.appliedPolicyId ?? null}, ${ctx.db.userId}, ${input.outputKind ?? "slides"}
            from public.course_versions where course_id = ${courseId}
          returning id, version_no`);
        versionId = rows[0].id;
        versionNo = rows[0].version_no;
      }
      await writeContent(tx, versionId, d);
      return { ok: true as const, courseId, versionId, versionNo };
    });
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;
    console.error("[courses] 下書きの保存に失敗", code ?? "unknown");
    return { ok: false, error: "保存できませんでした（編集の権限がない可能性があります）" };
  }
}

/**
 * 下書きの版を承認する。前の承認済みの版は「廃止」にし、教材の現在の版にする（以後この版の中身は変えられない）。
 * 運営（OEM の管理者）が標準教材の下書きを承認する＝「各社に提供」。各社の教材ライブラリに「未承認（運営提供）」で並ぶ
 * （各社の管理者が会社ごとに承認すると配信できる。approveProvidedCourse）。取り消していた提供も元に戻す
 */
export async function approveVersion(ctx: DalContext, versionId: string): Promise<{ ok: boolean; error?: string }> {
  const standard = ctx.isOem;
  if (!standard && !ctx.db.tenantId) return { ok: false, error: "承認する権限がありません" };
  try {
    return await withDbContext(ctx.db, async (tx) => {
      const v = await readVersion(tx, versionId);
      if (!v || v.scope !== (standard ? "standard" : "tenant") || v.status !== "draft") return { ok: false, error: "承認できる下書きが見つかりません" };
      if (v.deck.slides.length === 0 || v.deck.quiz.length === 0) return { ok: false, error: "スライドと確認テストのある版だけ承認できます" };
      const { rows: cur } = await tx.execute<{ current_version_id: string | null }>(
        standard
          ? sql`select current_version_id from public.courses where id = ${v.courseId} and scope = 'standard' and partner_id is null and tenant_id is null for update`
          : sql`select current_version_id from public.courses where id = ${v.courseId} and tenant_id = app.active_tenant_id() for update`);
      if (!cur[0]) return { ok: false, error: "承認する権限がありません" };
      const res = await tx.execute(sql`
        update public.course_versions
           set status = 'approved', approved_at = now(), approved_by = ${ctx.db.userId}, content_sha256 = ${deckSha256(v.deck)}
         where id = ${versionId} and status = 'draft'`);
      if ((res.rowCount ?? 0) !== 1) return { ok: false, error: "承認する権限がありません" };
      if (cur[0].current_version_id) {
        await tx.execute(sql`update public.course_versions set status = 'retired' where id = ${cur[0].current_version_id} and status = 'approved'`);
      }
      await tx.execute(sql`update public.courses set current_version_id = ${versionId}, updated_at = now() where id = ${v.courseId}`);
      if (standard) {
        // 標準教材は、承認した版の題名・説明・所要時間を教材の表示に使う（運営のスクリプトの承認と同じ）
        await tx.execute(sql`update public.courses set title = ${(v.deck.title || v.deck.keyword).slice(0, 100)},
                               description = ${v.deck.description ?? ""}, estimated_minutes = ${v.deck.estimated_minutes ?? 10},
                               withdrawn_at = null
                              where id = ${v.courseId}`);
      }
      return { ok: true };
    });
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;
    console.error("[courses] 承認に失敗", code ?? "unknown");
    return { ok: false, error: "承認できませんでした（編集の権限がない可能性があります）" };
  }
}

/**
 * 下書きの版を捨てる（一度も承認していない教材なら、教材ごと一覧から外す）。承認済みの版は捨てられない（DB のトリガー）。
 * 会社の管理者は自社の教材、運営（OEM の管理者）は標準教材の下書き
 */
export async function discardDraft(ctx: DalContext, versionId: string): Promise<boolean> {
  const standard = ctx.isOem;
  return withDbContext(ctx.db, async (tx) => {
    const { rows } = await tx.execute<{ course_id: string; current_version_id: string | null }>(sql`
      select v.course_id, c.current_version_id from public.course_versions v join public.courses c on c.id = v.course_id
       where v.id = ${versionId} and v.status = 'draft'
         and ${standard
           ? sql`c.scope = 'standard' and c.partner_id is null and c.tenant_id is null and app.can_manage_standard()`
           : sql`c.scope = 'tenant' and c.tenant_id = app.active_tenant_id()`}`);
    if (!rows[0]) return false;
    if (!rows[0].current_version_id) {
      // 一度も承認していない教材：生成履歴が版を指しているので版は消さず、教材ごと一覧から外す
      await tx.execute(sql`update public.courses set archived_at = now() where id = ${rows[0].course_id}`);
    } else {
      // 改訂の下書き（生成履歴とはつながっていない）は消す
      await tx.execute(sql`delete from public.course_versions where id = ${versionId} and status = 'draft'`);
    }
    return true;
  });
}

/** 配信・差し込みの元にできる版か（承認済みで、この会社が使える教材） */
export async function getApprovedVersionForUse(ctx: DalContext, versionId: string): Promise<VersionInfo | null> {
  const v = await getVersion(ctx, versionId);
  return v && v.status === "approved" ? v : null;
}

/**
 * 標準教材の提供を取り消す（withdraw）・もう一度提供する（運営だけ。RLS の courses_standard_update と app.can_manage_standard）。
 * 取り消しても、すでに承認した会社の一覧には残り、配信もできる（承認の記録は追記のみで消えない）
 */
export async function setStandardProvided(ctx: DalContext, courseId: string, provided: boolean): Promise<{ ok: boolean; error?: string }> {
  if (!ctx.isOem) return { ok: false, error: "運営（パートナーの管理者）だけが行えます" };
  const res = await withDbContext(ctx.db, (tx) =>
    tx.execute(sql`
      update public.courses set withdrawn_at = ${provided ? null : sql`now()`}, updated_at = now()
       where id = ${courseId} and scope = 'standard' and partner_id is null and tenant_id is null
         and current_version_id is not null and archived_at is null and app.can_manage_standard()
         and (withdrawn_at is null) = ${!provided}
      returning id`),
  ).catch(() => null);
  if (!res || res.rows.length === 0) return { ok: false, error: provided ? "提供できる教材が見つかりません" : "提供を取り消せる教材が見つかりません" };
  return { ok: true };
}

export type ApproveProvidedResult = { ok: true; created: boolean; approvedAt: string } | { ok: false; error: string };

/** 会社の管理者が、運営提供の標準教材の今の版を承認する（会社ごと。DB の関数 app.approve_provided_course） */
export async function approveProvidedCourse(ctx: DalContext, versionId: string): Promise<ApproveProvidedResult> {
  if (ctx.isOem || !ctx.db.tenantId) return { ok: false, error: "会社の管理者だけが承認できます" };
  try {
    const { rows } = await withDbContext(ctx.db, (tx) =>
      tx.execute<{ created: boolean; approved_at: string }>(
        sql`select created, to_char(approved_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI') as approved_at from app.approve_provided_course(${versionId}::uuid)`,
      ),
    );
    if (!rows[0]) return { ok: false, error: "承認できませんでした" };
    return { ok: true, created: rows[0].created, approvedAt: rows[0].approved_at };
  } catch (e) {
    const err = e as { cause?: { message?: string; code?: string }; message?: string; code?: string };
    const msg = `${err.cause?.message ?? ""} ${err.message ?? ""}`;
    if (msg.includes("approve_not_provided")) return { ok: false, error: "この教材の今の版は承認できません（提供が取り消されたか、新しい版に変わった可能性があります）" };
    if (msg.includes("approve_not_allowed") || (err.cause?.code ?? err.code) === "42501") return { ok: false, error: "承認する権限がありません（閲覧のみの管理者は承認できません）" };
    console.error("[courses] 標準教材の承認に失敗", err.cause?.code ?? err.code ?? "unknown");
    return { ok: false, error: "承認できませんでした" };
  }
}

export interface CourseApprovalRecord {
  courseTitle: string;
  versionNo: number;
  approvedAt: string;
  approvedBy: string;
  note: string | null;
}

/** 自社の標準教材の承認の記録（証跡・記録の画面。新しい順） */
export async function listCourseApprovals(ctx: DalContext): Promise<CourseApprovalRecord[]> {
  if (ctx.isOem) return [];
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{ title: string; version_no: number; approved_at: string; approved_by_label: string; note: string | null }>(sql`
      select c.title, v.version_no, to_char(a.approved_at at time zone 'Asia/Tokyo', 'YYYY/MM/DD HH24:MI') as approved_at,
             a.approved_by_label, a.note
        from public.tenant_course_approvals a
        join public.course_versions v on v.id = a.course_version_id
        join public.courses c on c.id = a.course_id
       where a.tenant_id = app.active_tenant_id()
       order by a.approved_at desc, c.title limit 200`),
  );
  return rows.map((r) => ({ courseTitle: r.title, versionNo: r.version_no, approvedAt: r.approved_at, approvedBy: r.approved_by_label, note: r.note }));
}
