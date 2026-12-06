/**
 * 会社の管理者が、同じメールアドレスで同じ会社の受講者にもなれることの確認：npm run test:admin-as-learner
 * （ISMS では管理者も教育の対象）。組み込みの Postgres（PGlite）にマイグレーションを当て、アプリの DAL を app_user（RLS つき）で動かす。
 * - 受講者管理（1人ずつ・CSV）で、管理者と同じアドレス（大文字・小文字の違いも）を受講者として登録できる
 * - 受講者が先にいても、運営が同じ会社の管理者として招待できる
 * - 別の会社・運営のアドレスを管理者として招待するのは、これまでどおり断る
 * - 管理者が受講リンクから受講しても、管理画面の権限・ログイン・アカウントは変わらない。受講者の文脈では管理の権限を持たない
 * Claude API は使わない。テスト用のデータは、この中だけのパートナー・会社（test-self-*）に入れる
 */
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

delete process.env.RESEND_API_KEY;
process.env.APP_BASE_URL = "http://localhost:3100";

const root = process.cwd();
let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};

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
  const partner = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-self-p', 'テスト用パートナー', 'テスト', true) returning id v");
  const tenant = (slug: string) =>
    one(`insert into tenants (partner_id, slug, display_name, plan_code, status) values ($1, $2, $3, 'monitor', 'active') returning id v`, [partner, slug, `${slug} 株式会社`]);
  const tA = await tenant("test-self-a");
  const tB = await tenant("test-self-b");
  const users = {
    owner: "00000000-0000-4000-8000-0000000000f1",
    ownerA: "00000000-0000-4000-8000-0000000000f2",
    adminA: "00000000-0000-4000-8000-0000000000f3",
    adminB: "00000000-0000-4000-8000-0000000000f4",
  };
  const emails: Record<keyof typeof users, string> = {
    owner: "unei@self.test",
    ownerA: "owner-a@self-a.test",
    adminA: "kanri@self-a.test",
    adminB: "kanri@self-b.test",
  };
  for (const [k, id] of Object.entries(users)) await pg.query("insert into auth.users (id, name, email) values ($1, $2, $3)", [id, k, emails[k as keyof typeof users]]);
  const mem = (user: string, scope: string, tid: string | null, role: string) =>
    pg.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')", [user, scope, partner, tid, role]);
  await mem(users.owner, "partner", null, "partner_owner");
  await mem(users.ownerA, "tenant", tA, "tenant_owner");
  await mem(users.adminA, "tenant", tA, "tenant_admin");
  await mem(users.adminB, "tenant", tB, "tenant_admin");

  type Ctx = import("@/lib/dal/context").DalContext;
  const O: Ctx = {
    admin: { user: { id: users.owner, name: "運営", email: emails.owner }, role: "partner_owner", session: { mode: "oem" } } as unknown as Ctx["admin"],
    isOem: true,
    db: { userId: users.owner, partnerId: partner, tenantId: null },
  };
  const ten = (userId: string, tenantId: string, role: string): Ctx => ({
    admin: { user: { id: userId, name: "x", email: "x@self.test" }, role, session: { mode: "tenant", tenantId } } as unknown as Ctx["admin"],
    isOem: false,
    db: { userId, tenantId, partnerId: null },
  });
  const A = ten(users.adminA, tA, "tenant_admin");
  const B = ten(users.adminB, tB, "tenant_admin");

  const { addMember, importMembersCsv, previewMembersCsv } = await import("@/lib/dal/member-writes");
  const { inviteTenantAdmin, isLoginBlocked } = await import("@/lib/dal/tenant-admin");
  const { issueLearnerLink } = await import("@/lib/dal/learner-links");
  const { listMyEnrollments, recordSlideView } = await import("@/lib/dal/learner");
  const { newToken } = await import("@/lib/learner/tokens");
  const { withDbContext } = await import("@/lib/db");
  const mailer = async () => ({ id: "mock" });
  const memberIdOf = (tid: string, email: string) => one<string | null>("select id v from members where tenant_id = $1 and lower(email) = lower($2)", [tid, email]);
  const adminState = async (ctx: Ctx) =>
    (
      await withDbContext(ctx.db, (tx) =>
        tx.execute<{ tid: string | null; role: string | null; edit: boolean }>(sql`select app.active_tenant_id() as tid, app.tenant_role() as role, app.can_edit_tenant() as edit`),
      )
    ).rows[0];
  const snapshot = () =>
    one<string>(
      `select json_build_object('users', (select json_agg(u order by u.id) from (select id, email, name from auth.users) u),
                                'memberships', (select json_agg(m order by m.user_id, m.tenant_id) from (select user_id, tenant_id, role, status from memberships) m),
                                'accounts', (select count(*) from auth.accounts))::text v`,
    );

  // ============================================================== 1. 受講者として登録
  console.log("\n■ 管理者と同じアドレスを、同じ会社の受講者として登録する");
  const before = await snapshot();
  const r1 = await addMember(A, { name: "管理 一郎", email: "KANRI@self-a.test", department: "総務部", groups: [] });
  check("受講者管理（1人ずつ）で、自分（管理者）と同じアドレスを登録できる（大文字・小文字の違いも）", r1.ok, r1.ok ? "" : r1.error);
  const dup = await addMember(A, { name: "管理 一郎", email: "kanri@self-a.test", department: "", groups: [] });
  check("同じ会社の受講者どうしの重複は、これまでどおり断る", !dup.ok);
  const csv = "氏名,メールアドレス,部署,グループ\n管理 オーナー,owner-a@self-a.test,経営,\n";
  const pv = await previewMembersCsv(A, csv);
  check("CSV の確認で、会社の別の管理者（オーナー）のアドレスがエラーにならない", "rows" in pv && pv.rows.length === 1 && pv.rows[0].errors.length === 0);
  const imp = await importMembersCsv(A, csv);
  check("CSV の取り込みで、管理者のアドレスを受講者として登録できる", imp.ok, imp.ok ? "" : imp.error);
  check("受講者を登録しても、管理者のアカウント・所属は変わらない", (await snapshot()) === before);
  const mA = (await memberIdOf(tA, emails.adminA))!;
  check("受講者の行は管理者のユーザーとは結び付かない（別の記録）", (await one("select user_id v from members where id = $1", [mA])) === null);

  console.log("\n■ 受講者が先にいる場合・ほかの会社との関係");
  await addMember(B, { name: "先に受講者", email: "sensei@self-b.test", department: "", groups: [] });
  const inv = await inviteTenantAdmin(O, tB, { name: "先に受講者", email: "sensei@self-b.test", role: "tenant_admin" }, {}, mailer);
  check("受講者として登録済みのアドレスを、運営が同じ会社の管理者として招待できる", inv.ok, inv.error ?? "");
  const invOther = await inviteTenantAdmin(O, tB, { name: "x", email: emails.adminA, role: "tenant_admin" }, {}, mailer);
  check("別の会社の管理者のアドレスを管理者として招待するのは、これまでどおり断る", !invOther.ok);
  const invOem = await inviteTenantAdmin(O, tB, { name: "x", email: emails.owner, role: "tenant_admin" }, {}, mailer);
  check("運営のアドレスを会社の管理者として招待するのは、これまでどおり断る", !invOem.ok);

  // ============================================================== 2. 受講リンクから受講
  console.log("\n■ 管理者が受講リンクから受講しても、管理画面に影響しない");
  const course = await one(
    "insert into courses (partner_id, tenant_id, scope, slug, title, estimated_minutes) values ($1, $2, 'tenant', 'self-course', '自社の教材', 5) returning id v",
    [partner, tA],
  );
  const version = await one(
    "insert into course_versions (course_id, partner_id, tenant_id, version_no, status) values ($1, $2, $3, 1, 'draft') returning id v",
    [course, partner, tA],
  );
  await pg.query("insert into slides (course_version_id, position, title, bullets, narration) values ($1, 1, 'はじめに', array['要点']::text[], 'ナレーション')", [version]);
  await pg.query("update course_versions set status = 'approved', approved_at = now() where id = $1", [version]);
  await pg.query("update courses set current_version_id = $1 where id = $2", [version, course]);
  const delivery = await one(
    "insert into deliveries (partner_id, tenant_id, course_version_id, title, due_on, created_by) values ($1, $2, $3, '管理者も受講', current_date + 14, $4) returning id v",
    [partner, tA, version, users.adminA],
  );
  await pg.query("insert into enrollments (partner_id, tenant_id, delivery_id, member_id) values ($1, $2, $3, $4)", [partner, tA, delivery, mA]);

  const beforeLearn = await snapshot();
  const stateBefore = await adminState(A);
  const link = await issueLearnerLink(A, mA, delivery);
  check("管理者が自分（受講者）の受講リンクを発行できる", link.ok);
  // 受講リンクを開いた形（/learn の Cookie。管理画面のログイン（Better Auth）とは別）
  const linkToken = newToken();
  await pg.query("update learner_link_tokens set token_hash = $1 where member_id = $2", [linkToken.hash, mA]);
  const session = newToken();
  const redeemed = await withDbContext({}, (tx) =>
    tx.execute<{ member_id: string; tenant_id: string }>(sql`select * from app.redeem_learner_link(${linkToken.hash}, ${session.hash})`),
  );
  check("受講リンクで受講者としてログインできる", redeemed.rows[0]?.member_id === mA);
  const L = {
    memberId: mA,
    tenantId: tA,
    partnerId: partner,
    name: "管理 一郎",
    tenantName: "test-self-a 株式会社",
    db: { memberId: mA, tenantId: tA },
  };
  const mine = await listMyEnrollments(L);
  check("受講画面に自分の配信が出る", mine.length === 1 && mine[0].delivery_id === delivery);
  check("受講の記録を付けられる", (await recordSlideView(L, delivery, 1, 30)).ok);

  const learnerView = (
    await withDbContext(L.db, (tx) =>
      tx.execute<{ tid: string | null; role: string | null; edit: boolean; members: number; memberships: number }>(sql`
        select app.active_tenant_id() as tid, app.tenant_role() as role, app.can_edit_tenant() as edit,
               (select count(*)::int from public.members) as members, (select count(*)::int from public.memberships) as memberships`),
    )
  ).rows[0];
  check("受講者の文脈では管理の権限を持たない（会社の文脈・役割・編集の権限なし）", learnerView.tid === null && learnerView.role === null && learnerView.edit === false);
  check("受講者の文脈では自分の受講者の行だけ見え、管理者の所属は見えない", learnerView.members === 1 && learnerView.memberships === 0);
  const learnerWrite = await withDbContext(L.db, (tx) => tx.execute(sql`insert into public.groups (partner_id, tenant_id, name) values (${partner}::uuid, ${tA}::uuid, '受講者が作る')`)).then(
    () => true,
    () => false,
  );
  check("受講者の文脈では管理の操作（グループの作成）はできない", !learnerWrite);

  const stateAfter = await adminState(A);
  check("受講したあとも管理画面の権限は同じ（会社・役割・編集の権限）", JSON.stringify(stateAfter) === JSON.stringify(stateBefore) && stateAfter.role === "tenant_admin" && stateAfter.edit === true);
  check("受講したあとも管理者のアカウント・所属は変わらない（ユーザーが増えない・役割が変わらない）", (await snapshot()) === beforeLearn);
  check("受講したあとも管理画面のログインは断られない", !(await isLoginBlocked(users.adminA)));
  check("管理画面の受講者一覧に、管理者本人の受講の進み具合が出る（受講中）", (await one("select status v from enrollments where member_id = $1", [mA])) === "in_progress");

  console.log(failures === 0 ? "\nすべて成功しました" : `\n${failures} 件失敗しました`);
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
