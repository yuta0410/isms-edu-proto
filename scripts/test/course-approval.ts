/**
 * 標準教材の承認を各社の管理者が行う流れ（0021）の確認：npm run test:course-approval
 * 組み込みの Postgres（PGlite）にマイグレーションを当て、アプリの DAL を app_user（RLS つき）でそのまま動かす。
 * Claude API は使わない（教材は手で作る）。書き出し用のサーバーは模擬（HTTP）。
 * - 運営が「各社に提供」→ 各社で「未承認（運営提供）」→ A社が承認 → A社だけ配信できる・B社は未承認のまま
 * - 「スライドと動画」で作った教材は、提供したときに全社共通の動画の書き出しを依頼する
 * - 承認の記録（承認者・日時。追記のみ）と証跡のスナップショット
 * - 提供の取り消し（未承認の会社の一覧から下がる・承認した会社には残る）、もう一度提供
 * - 新しい版を提供すると、各社はもう一度承認するまで配信できない（前の版の承認の記録は残る）
 * - 権限：運営以外は提供できない・会社の管理者は他社の承認を作れない・承認の記録は変えられない・閲覧のみの管理者は承認できない
 * テスト用のデータは、この中だけのパートナー・会社（test-approve-*）に入れる（デモの会社は使わない）
 */
import { createServer } from "node:http";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

process.env.RENDER_WORKER_SECRET = "test-worker-secret-0123456789";
process.env.RENDER_CALLBACK_SECRET = "test-callback-secret-0123456789";
process.env.R2_BUCKET = "test-bucket";
process.env.R2_ENDPOINT = "http://127.0.0.1:9";
process.env.R2_ACCESS_KEY_ID = "test";
process.env.R2_SECRET_ACCESS_KEY = "test";
process.env.APP_BASE_URL = "http://localhost:3100";
delete process.env.RENDER_CALLBACK_URL;
delete process.env.RESEND_API_KEY;

const root = process.cwd();
let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};

const deck = (title: string) => ({
  keyword: title,
  title,
  description: "テスト用",
  estimated_minutes: 8,
  slides: [
    { title: "はじめに", bullets: ["要点"], narration: "ナレーション", section: "intro" as const, sources: [{ kind: "public" as const, key: "ipa_6rules", title: "情報セキュリティ6か条" }] },
    { title: "ルール", bullets: ["要点"], narration: "ナレーション", section: "rule" as const, sources: [] as import("@/lib/types").SlideSource[] },
  ],
  quiz: [{ question: "どうしますか", options: ["A", "B", "C", "D"], answer_index: 1, explanation: "理由" }],
});

async function main() {
  const pg = new PGlite();
  await migrate(drizzle(pg), { migrationsFolder: join(root, "db", "migrations") });
  const pdb = drizzle(pg);
  const g = globalThis as unknown as { __ismsDb?: unknown; __ismsDbChecked?: Promise<void> };
  g.__ismsDbChecked = Promise.resolve();
  g.__ismsDb = {
    transaction: <T>(fn: (tx: unknown) => Promise<T>) =>
      pdb.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        const wrapped = new Proxy(tx, {
          get(t, k) {
            if (k === "execute") {
              return async (query: Parameters<typeof tx.execute>[0]) => {
                const r = (await t.execute(query)) as unknown as { rows: unknown[]; affectedRows?: number };
                return { ...r, rowCount: r.affectedRows ?? r.rows.length };
              };
            }
            return Reflect.get(t, k);
          },
        });
        return fn(wrapped);
      }),
  };

  const one = async <T = string>(text: string, params: unknown[] = []) => (await pg.query<{ v: T }>(text, params)).rows[0]?.v as T;
  const partner = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-approve-p', 'テスト用パートナー', 'テスト', true) returning id v");
  const other = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-approve-q', '別のテスト用パートナー', '別', true) returning id v");
  const tenant = (p: string, slug: string) =>
    one(`insert into tenants (partner_id, slug, display_name, plan_code, status) values ($1, $2, $3, 'monitor', 'active') returning id v`, [p, slug, `${slug} 株式会社`]);
  const tA = await tenant(partner, "test-approve-a");
  const tB = await tenant(partner, "test-approve-b");
  const tZ = await tenant(other, "test-approve-z");
  const users = {
    owner: "00000000-0000-4000-8000-0000000000e1",
    consultant: "00000000-0000-4000-8000-0000000000e2",
    adminA: "00000000-0000-4000-8000-0000000000e3",
    viewerA: "00000000-0000-4000-8000-0000000000e4",
    adminB: "00000000-0000-4000-8000-0000000000e5",
    adminZ: "00000000-0000-4000-8000-0000000000e6",
  };
  const names: Record<string, string> = { adminA: "承認 A子", adminB: "承認 B男" };
  for (const [k, id] of Object.entries(users)) await pg.query("insert into auth.users (id, name, email) values ($1, $2, $3)", [id, names[k] ?? k, `${k}@approve.test`]);
  const mem = (user: string, scope: string, pid: string, tid: string | null, role: string) =>
    pg.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')", [user, scope, pid, tid, role]);
  await mem(users.owner, "partner", partner, null, "partner_owner");
  await mem(users.consultant, "partner", partner, null, "partner_consultant");
  await mem(users.adminA, "tenant", partner, tA, "tenant_admin");
  await mem(users.viewerA, "tenant", partner, tA, "tenant_viewer");
  await mem(users.adminB, "tenant", partner, tB, "tenant_admin");
  await mem(users.adminZ, "tenant", other, tZ, "tenant_admin");
  // 配信の対象（A社・B社のグループと受講者）
  const groupOf = async (p: string, t: string) => {
    const gid = await one("insert into groups (partner_id, tenant_id, name) values ($1, $2, '全社員') returning id v", [p, t]);
    const mid = await one("insert into members (partner_id, tenant_id, name, status) values ($1, $2, '受講 太郎', 'active') returning id v", [p, t]);
    await pg.query("insert into group_members (partner_id, tenant_id, group_id, member_id) values ($1, $2, $3, $4)", [p, t, gid, mid]);
    return { gid, mid };
  };
  const gA = await groupOf(partner, tA);
  await groupOf(partner, tB);

  type Ctx = import("@/lib/dal/context").DalContext;
  const oem = (userId: string, role: string): Ctx => ({
    admin: { user: { id: userId, name: "運営", email: "o@approve.test" }, role, session: { mode: "oem" } } as unknown as Ctx["admin"],
    isOem: true,
    db: { userId, partnerId: partner, tenantId: null },
  });
  const ten = (userId: string, tenantId: string, role = "tenant_admin"): Ctx => ({
    admin: { user: { id: userId, name: "x", email: "x@approve.test" }, role, session: { mode: "tenant", tenantId } } as unknown as Ctx["admin"],
    isOem: false,
    db: { userId, tenantId, partnerId: null },
  });
  const O = oem(users.owner, "partner_owner");
  const C = oem(users.consultant, "partner_consultant");
  const A = ten(users.adminA, tA);
  const AV = ten(users.viewerA, tA, "tenant_viewer");
  const B = ten(users.adminB, tB);
  const Z = ten(users.adminZ, tZ);

  // 模擬の書き出し用サーバー
  const received: { tenantId: string | null }[] = [];
  const worker = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      received.push(JSON.parse(raw));
      res.writeHead(202).end();
    });
  });
  await new Promise<void>((r) => worker.listen(0, "127.0.0.1", r));
  process.env.RENDER_WORKER_URL = `http://127.0.0.1:${(worker.address() as { port: number }).port}`;

  const { saveDraft, approveVersion, listCourses, approveProvidedCourse, setStandardProvided, listCourseApprovals, getVersion } = await import("@/lib/dal/courses");
  const { approveAndRequestRender } = await import("@/lib/dal/render-jobs");
  const { previewDelivery } = await import("@/lib/dal/delivery-writes");
  const { issueEvidence } = await import("@/lib/dal/evidence");
  const { withDbContext } = await import("@/lib/db");
  const row = async (ctx: Ctx, courseId: string) => (await listCourses(ctx)).find((c) => c.courseId === courseId) ?? null;
  const tryDeliver = (ctx: Ctx, tenantId: string, versionId: string) =>
    withDbContext(ctx.db, (tx) =>
      tx.execute(sql`insert into public.deliveries (partner_id, tenant_id, course_version_id, title, due_on, created_by)
                     values (${partner}::uuid, ${tenantId}::uuid, ${versionId}::uuid, 'テスト配信', current_date + 14, ${ctx.db.userId}::uuid) returning id`),
    ).then((r) => (r.rows[0] as { id: string }).id, () => null);

  // ============================================================== 1. 提供
  console.log("\n■ 運営が「各社に提供」する");
  const s = await saveDraft(O, { courseId: null, deck: deck("テスト標準教材"), generatedBy: "manual", changeNote: "作成", outputKind: "both" });
  if (!s.ok) throw new Error(s.error);
  check("提供前の下書きは各社に見えない", (await row(A, s.courseId)) === null);
  check("担当者（partner_consultant）は提供できない", !(await approveVersion(C, s.versionId)).ok);
  check("会社の管理者は提供できない", !(await approveVersion(A, s.versionId)).ok && (await getVersion(O, s.versionId))?.status === "draft");
  const prov = await approveAndRequestRender(O, s.versionId);
  check("運営が提供できる", prov.ok, prov.error ?? "");
  check("「スライドと動画」で作った教材は、提供したときに全社共通の動画の書き出しを依頼する", prov.render?.ok === true && received.length === 1 && received[0].tenantId === null);
  const oRow = await row(O, s.courseId);
  check("運営の一覧：提供中・承認した会社 0社", oRow?.provided === true && oRow.approvedTenants === 0);

  // ============================================================== 2. 各社で未承認
  console.log("\n■ 各社では「未承認（運営提供）」");
  for (const [label, ctx] of [["A社", A], ["B社", B], ["別のパートナーの会社", Z]] as const) {
    const r = await row(ctx, s.courseId);
    check(`${label}の教材ライブラリに並ぶ・未承認・配信できない`, r !== null && r.scope === "standard" && r.approval === null && r.deliverable === false);
  }
  check("A社：中身（スライド・確認テスト・出典）を読める", ((await getVersion(A, s.versionId))?.deck.slides[0].sources ?? []).length === 1 && (await getVersion(A, s.versionId))?.deck.quiz.length === 1);
  const pre = await previewDelivery(A, (await getVersion(A, s.versionId))!.courseSlug, [gA.gid]);
  check("A社：承認する前は配信の対象にならない（配信設定）", "courseTitle" in pre && pre.courseTitle === null);
  check("A社：承認する前は DB でも配信できない（トリガー）", (await tryDeliver(A, tA, s.versionId)) === null);

  // ============================================================== 3. A社が承認
  console.log("\n■ A社が承認 → A社だけ配信できる");
  check("閲覧のみの管理者は承認できない", !(await approveProvidedCourse(AV, s.versionId)).ok);
  check("運営は会社として承認できない", !(await approveProvidedCourse(O, s.versionId)).ok);
  const ap = await approveProvidedCourse(A, s.versionId);
  check("A社の管理者が承認できる", ap.ok && ap.created);
  const again = await approveProvidedCourse(A, s.versionId);
  check("同じ版をもう一度承認しても記録は増えない", again.ok && !again.created && Number(await one("select count(*)::int v from tenant_course_approvals")) === 1);
  const rA = await row(A, s.courseId);
  check("A社：承認済み・承認者と日時・配信できる", rA?.deliverable === true && rA.approval?.versionId === s.versionId && rA.approval.approvedBy === "承認 A子" && /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/.test(rA.approval.approvedAt));
  const preA = await previewDelivery(A, rA!.slug, [gA.gid]);
  check("A社：配信設定で教材を選べる", "courseTitle" in preA && preA.courseTitle === "テスト標準教材");
  const dA = await tryDeliver(A, tA, s.versionId);
  check("A社：配信できる", dA !== null);
  const rB = await row(B, s.courseId);
  check("B社：未承認のまま・配信できない", rB?.approval === null && rB.deliverable === false && (await tryDeliver(B, tB, s.versionId)) === null);
  check("運営の一覧：承認した会社 1社", (await row(O, s.courseId))?.approvedTenants === 1);

  console.log("\n■ 承認の記録（追記のみ）・証跡");
  const recA = await listCourseApprovals(A);
  check("A社の証跡・記録の画面に承認の記録（教材・版・日時・承認者）", recA.length === 1 && recA[0].courseTitle === "テスト標準教材" && recA[0].versionNo === 1 && recA[0].approvedBy === "承認 A子");
  check("B社には A社の承認の記録は見えない", (await listCourseApprovals(B)).length === 0);
  const bForA = await withDbContext(B.db, (tx) =>
    tx.execute(sql`insert into public.tenant_course_approvals (partner_id, tenant_id, course_id, course_version_id, approved_by, approved_by_label)
                   values (${partner}::uuid, ${tB}::uuid, ${s.courseId}::uuid, ${s.versionId}::uuid, ${users.adminB}::uuid, 'x')`)).then(() => true, () => false);
  check("会社の管理者は承認の記録を直接書けない（関数を通すだけ）", !bForA);
  const forOther = await withDbContext(B.db, (tx) =>
    tx.execute(sql`insert into public.tenant_course_approvals (partner_id, tenant_id, course_id, course_version_id, approved_by, approved_by_label)
                   values (${partner}::uuid, ${tA}::uuid, ${s.courseId}::uuid, ${s.versionId}::uuid, ${users.adminB}::uuid, 'x')`)).then(() => true, () => false);
  check("B社の管理者は A社の承認を作れない", !forOther);
  const upd = await withDbContext(A.db, (tx) => tx.execute(sql`update public.tenant_course_approvals set approved_by_label = '書き換え'`)).then(() => true, () => false);
  const del = await withDbContext(A.db, (tx) => tx.execute(sql`delete from public.tenant_course_approvals`)).then(() => true, () => false);
  check("会社の管理者は自社の承認の記録も変えられない・消せない", !upd && !del);
  const ownerUpd = await pg.query("update tenant_course_approvals set approved_by_label = 'x'").then(() => true, () => false);
  check("DB の所有者でも承認の記録は書き換えられない（トリガー）", !ownerUpd && (await one("select approved_by_label v from tenant_course_approvals")) === "承認 A子");
  await pg.query("insert into enrollments (partner_id, tenant_id, delivery_id, member_id) values ($1, $2, $3, $4)", [partner, tA, dA, gA.mid]);
  const ev = await issueEvidence(A, { from: "2000-01-01", to: "2100-01-01", courseId: null, groupId: null });
  const evV = ev.ok ? ev.snapshot.courses[0]?.versions[0] : undefined;
  check("証跡（PDF のもと）に自社の承認の日時と承認者が載る", ev.ok && evV?.company_approval?.approved_by === "承認 A子" && !!evV.company_approval.approved_at, ev.ok ? "" : ev.error);

  // ============================================================== 4. 提供の取り消し
  console.log("\n■ 提供の取り消し");
  check("担当者は提供を取り消せない", !(await setStandardProvided(C, s.courseId, false)).ok);
  const aw = await withDbContext(A.db, (tx) => tx.execute(sql`update public.courses set withdrawn_at = now() where id = ${s.courseId}::uuid`));
  check("会社の管理者は提供を取り消せない（RLS で0件）", (aw as { rowCount?: number }).rowCount === 0);
  check("運営が提供を取り消せる", (await setStandardProvided(O, s.courseId, false)).ok);
  check("未承認の B社・別のパートナーの会社の一覧から下がる", (await row(B, s.courseId)) === null && (await row(Z, s.courseId)) === null);
  const rA2 = await row(A, s.courseId);
  check("承認した A社には残り、配信もできる", rA2?.deliverable === true && (await tryDeliver(A, tA, s.versionId)) !== null);
  check("取り消し中は B社は承認できない", !(await approveProvidedCourse(B, s.versionId)).ok);
  check("運営の一覧：提供を取り消し済み", (await row(O, s.courseId))?.provided === false);
  check("もう一度提供すると B社にまた並ぶ", (await setStandardProvided(O, s.courseId, true)).ok && (await row(B, s.courseId))?.approval === null);

  // ============================================================== 5. 新しい版
  console.log("\n■ 新しい版を提供したとき");
  const rev = await saveDraft(O, { courseId: s.courseId, deck: deck("テスト標準教材（改訂）"), generatedBy: "manual", changeNote: "改訂", outputKind: "slides" });
  if (!rev.ok) throw new Error(rev.error);
  check("改訂の下書きは各社に見えない（A社は第1版のまま配信できる）", (await getVersion(A, rev.versionId)) === null && (await row(A, s.courseId))?.deliverable === true);
  const before = received.length;
  const p2 = await approveAndRequestRender(O, rev.versionId);
  check("第2版を提供（スライドだけなので書き出しは依頼しない）", p2.ok && p2.render === undefined && received.length === before);
  const rA3 = await row(A, s.courseId);
  check("A社：第1版の承認は残るが、第2版はもう一度承認するまで配信できない", rA3?.approval?.versionNo === 1 && rA3.current?.versionNo === 2 && rA3.deliverable === false);
  check("A社：古い版（第1版）はもう承認できない", !(await approveProvidedCourse(A, s.versionId)).ok);
  check("A社：第2版を承認すると配信できる", (await approveProvidedCourse(A, rev.versionId)).ok && (await row(A, s.courseId))?.deliverable === true);
  check("承認の記録は第1版・第2版の2件", (await listCourseApprovals(A)).map((r) => r.versionNo).sort().join(",") === "1,2");
  check("B社は第2版も未承認のまま", (await row(B, s.courseId))?.deliverable === false);

  // ============================================================== 6. 自社規定の差し込み
  console.log("\n■ 承認しないまま自社版を作る");
  const own = await saveDraft(B, { courseId: null, deck: deck("B社版"), sourceVersionId: rev.versionId, generatedBy: "manual", changeNote: "差し込み" });
  check("B社は承認しないまま「自社規定を差し込む」で自社版を作れる", own.ok);

  worker.close();
  console.log(failures === 0 ? "\nすべて成功しました" : `\n${failures} 件失敗しました`);
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
