/**
 * 新規テナント開設（OEM の顧客・アカウント管理）の確認：npm run test:tenant-onboarding
 * 組み込みの Postgres（PGlite）にマイグレーションを当て、アプリの DAL（lib/dal/tenant-admin・tenants）を
 * app_user（RLS つき）でそのまま動かす。メールは送らない（模擬の送信で中身を確かめる）。Claude API は使わない。
 * - 開設 → 招待メール（パスワード設定のリンク）→ 一覧に出る → 監査ログに残る
 * - 運営（partner_owner）以外は断られる：担当者（partner_consultant）・会社の管理者。アプリを通さず DB を直接触っても断られる
 * - 会社名・識別名の重複、メールアドレスの形、ほかの会社・運営で使っているアドレスは断られる
 * - 追加招待・送り直し（前のリンクは使えなくなる）
 * - 停止中は管理者がログインできず（app.login_blocked）、RLS で何も見えない。受講者のリンクも使えない。再開すると戻る
 * テスト用のデータは、この中だけのパートナー・会社（test-onboard-*）に入れる（デモの会社は使わない）
 */
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

process.env.APP_BASE_URL = "https://app.example.test";
delete process.env.RESEND_API_KEY;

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
  const partner = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-onboard-p', 'テスト用パートナー', 'テスト', true) returning id v");
  const otherPartner = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-onboard-q', '別のテスト用パートナー', '別', true) returning id v");
  const existing = await one(
    "insert into tenants (partner_id, slug, display_name, plan_code, status) values ($1, 'test-onboard-old', '既存のテスト会社', 'monitor', 'active') returning id v",
    [partner],
  );
  const users = {
    owner: "00000000-0000-4000-8000-0000000000d1",
    consultant: "00000000-0000-4000-8000-0000000000d2",
    oldAdmin: "00000000-0000-4000-8000-0000000000d3",
    otherOwner: "00000000-0000-4000-8000-0000000000d4",
  };
  for (const [name, id] of Object.entries(users)) await pg.query("insert into auth.users (id, name, email) values ($1, $2, $3)", [id, name, `${name}@onboard.test`]);
  const mem = (user: string, scope: string, pid: string, tid: string | null, role: string) =>
    pg.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')", [user, scope, pid, tid, role]);
  await mem(users.owner, "partner", partner, null, "partner_owner");
  await mem(users.consultant, "partner", partner, null, "partner_consultant");
  await mem(users.oldAdmin, "tenant", partner, existing, "tenant_owner");
  await mem(users.otherOwner, "partner", otherPartner, null, "partner_owner");

  type Ctx = import("@/lib/dal/context").DalContext;
  const oem = (userId: string, role: string, pid = partner): Ctx => ({
    admin: { user: { id: userId, name: "x", email: `${userId}@onboard.test` }, role, session: { mode: "oem" } } as unknown as Ctx["admin"],
    isOem: true,
    db: { userId, partnerId: pid, tenantId: null },
  });
  const ten = (userId: string, tenantId: string): Ctx => ({
    admin: { user: { id: userId, name: "x", email: "x@onboard.test" }, role: "tenant_owner", session: { mode: "tenant", tenantId } } as unknown as Ctx["admin"],
    isOem: false,
    db: { userId, tenantId, partnerId: null },
  });
  const O = oem(users.owner, "partner_owner");
  const C = oem(users.consultant, "partner_consultant");
  // アプリの確認をすり抜けたつもりで、担当者が「管理者」を名乗った場合（DB で断られるか）
  const Cfake = oem(users.consultant, "partner_owner");
  const T = ten(users.oldAdmin, existing);

  const sent: { to: string; subject: string; text: string }[] = [];
  const mailer = async (m: { to: string; subject: string; text: string }) => {
    sent.push(m);
    return { id: `mock-${sent.length}` };
  };

  const { createTenant, inviteTenantAdmin, setTenantStatus, listTenantAdmins, listTakenSlugs, isLoginBlocked } = await import("@/lib/dal/tenant-admin");
  const { listTenantAccounts } = await import("@/lib/dal/tenants");
  const { withDbContext } = await import("@/lib/db");
  const { suggestSlug, uniqueSlug } = await import("@/lib/tenant-onboarding");
  const base = { plan: "monitor" as const, renewalOn: "2027-03-31", note: "テスト用のメモ" };
  const tokenOf = (text: string) => /token=([A-Za-z0-9]+)/.exec(text)?.[1] ?? "";
  const tokenUser = (token: string) => one<string | null>("select value v from auth.verifications where identifier = $1", [`reset-password:${token}`]);
  const audits = async (action: string) => Number(await one("select count(*)::int v from audit_events where action = $1", [action]));

  // ============================================================== 識別名の案
  console.log("\n■ 識別名の案");
  check("英字を含む会社名から案を作る", suggestSlug("株式会社ABC商事") === "abc" && suggestSlug("Acme Corp.") === "acme-corp");
  check("英字のない会社名は tenant-〇〇", /^tenant-[a-z0-9]{4}$/.test(suggestSlug("株式会社テスト", () => "ab12")));
  check("使われている識別名は -2・-3 を付ける", uniqueSlug("acme", ["acme", "acme-2"]) === "acme-3");

  // ============================================================== 1. 開設
  console.log("\n■ 開設 → 招待メール → 一覧に出る");
  const input = {
    ...base,
    name: "テスト開設株式会社",
    slug: "test-onboard-new",
    admins: [
      { name: "管理 太郎", email: "Taro@Onboard-Client.test", role: "tenant_owner" as const },
      { name: "管理 花子", email: "hanako@onboard-client.test", role: "tenant_admin" as const },
    ],
  };
  const res = await createTenant(O, input, mailer);
  check("運営が開設できる", res.ok, res.ok ? "" : res.errors.join(" / "));
  if (!res.ok) throw new Error("開設に失敗");
  check("招待メールを管理者の人数分送る", sent.length === 2 && res.invites.every((i) => i.sent));
  check("宛先は小文字にそろえる・画面には伏せた宛先だけ返す", sent[0].to === "taro@onboard-client.test" && res.invites[0].to === "ta***@onboard-client.test");
  check("メールに会社名とパスワード設定のリンク（有効期限72時間）", sent[0].subject.includes("テスト開設株式会社") && sent[0].text.includes("https://app.example.test/reset-password?token=") && sent[0].text.includes("72時間"));
  const t1 = tokenOf(sent[0].text);
  const taro = await one<string>("select id::text v from auth.users where email = 'taro@onboard-client.test'");
  check("リンクのトークンは管理者のパスワード設定用として登録される", t1.length >= 24 && (await tokenUser(t1)) === taro);
  const row = await one<{ plan_code: string; status: string; note: string; contract_renewal_on: string }>(
    "select row_to_json(t)::jsonb v from (select plan_code, status, note, contract_renewal_on::text from tenants where id = $1) t",
    [res.tenantId],
  );
  check("プラン・状態・更新日・メモが入る", row.plan_code === "monitor" && row.status === "active" && row.contract_renewal_on === "2027-03-31" && row.note === "テスト用のメモ");
  const list = await listTenantAccounts(O);
  const listed = list.find((x) => x.db_id === res.tenantId);
  check("顧客・アカウント管理の一覧に出る（稼働中・管理者の名前）", listed?.name === "テスト開設株式会社" && listed.status === "active" && listed.admin_name === "管理 太郎");
  const admins = (await listTenantAdmins(O)).filter((a) => a.tenantId === res.tenantId);
  check("管理者2人が「招待中」（パスワード未設定）で並ぶ", admins.length === 2 && admins.every((a) => !a.hasPassword));
  check("監査ログに開設と招待が残る", (await audits("tenant.create")) === 1 && (await audits("tenant.invite")) === 2);
  const meta = await one<Record<string, unknown>>("select metadata v from audit_events where action = 'tenant.create'");
  check("監査ログにメールアドレス・氏名は入れない", !JSON.stringify(meta).includes("@") && !JSON.stringify(meta).includes("管理"));
  check("識別名の一覧に入る（次の案の重複を避ける）", (await listTakenSlugs(O)).includes("test-onboard-new"));

  // ============================================================== 2. 運営以外は断られる
  console.log("\n■ 運営以外は断られる");
  const before = sent.length;
  const c1 = await createTenant(C, { ...input, name: "担当者の会社", slug: "test-onboard-c" }, mailer);
  check("担当者（partner_consultant）は開設できない（画面）", !c1.ok);
  const c2 = await createTenant(Cfake, { ...input, name: "担当者の会社", slug: "test-onboard-c", admins: [{ name: "x", email: "x@onboard-client.test", role: "tenant_owner" }] }, mailer);
  check("担当者が管理者を名乗っても DB が断る（RLS）", !c2.ok && Number(await one("select count(*)::int v from tenants where slug = 'test-onboard-c'")) === 0);
  const directInvite = await withDbContext(C.db, (tx) =>
    tx.execute(sql`select * from app.invite_tenant_admin(${res.tenantId}::uuid, 'y@onboard-client.test', 'y', 'tenant_owner', ${"a".repeat(32)}, 72)`)).then(() => true, () => false);
  check("担当者は DB の招待の関数も使えない", !directInvite);
  const directSuspend = await withDbContext(C.db, (tx) => tx.execute(sql`update public.tenants set status = 'suspended' where id = ${res.tenantId}::uuid`));
  check("担当者は会社の状態を変えられない（RLS で0件）", (directSuspend as { rowCount?: number }).rowCount === 0 && (await one("select status v from tenants where id = $1", [res.tenantId])) === "active");
  check("担当者には管理者の一覧（メールアドレス）を返さない", (await listTenantAdmins(Cfake)).length === 0);
  const tenantInsert = await withDbContext(T.db, (tx) =>
    tx.execute(sql`insert into public.tenants (partner_id, slug, display_name) values (${partner}::uuid, 'test-onboard-t', 'x')`)).then(() => true, () => false);
  check("会社の管理者は会社を作れない（RLS）", !tenantInsert);
  const tenantInvite = await withDbContext(T.db, (tx) =>
    tx.execute(sql`select * from app.invite_tenant_admin(${existing}::uuid, 'z@onboard-client.test', 'z', 'tenant_owner', ${"b".repeat(32)}, 72)`)).then(() => true, () => false);
  check("会社の管理者は DB の招待の関数を使えない", !tenantInvite);
  check("会社の管理者は画面の開設もできない", !(await createTenant(T, { ...input, name: "x社", slug: "test-onboard-x" }, mailer)).ok);
  const otherRes = await inviteTenantAdmin(oem(users.otherOwner, "partner_owner", otherPartner), res.tenantId, { name: "他社", email: "other@onboard-client.test", role: "tenant_owner" }, {}, mailer);
  check("別のパートナーの運営は、担当外の会社に招待できない", !otherRes.ok);
  check("断られた操作ではメールを送らない", sent.length === before);

  // ============================================================== 3. 重複・形
  console.log("\n■ 重複・入力の形");
  const dupName = await createTenant(O, { ...input, slug: "test-onboard-dup" }, mailer);
  check("同じ会社名は断られる", !dupName.ok && dupName.errors.some((e) => e.includes("会社名")));
  const dupSlug = await createTenant(O, { ...input, name: "別の会社" }, mailer);
  check("同じ識別名は断られる", !dupSlug.ok && dupSlug.errors.some((e) => e.includes("識別名")));
  const badEmail = await createTenant(O, { ...input, name: "形の確認", slug: "test-onboard-bad", admins: [{ name: "a", email: "not-an-address", role: "tenant_owner" }] }, mailer);
  check("メールアドレスの形が正しくないと断られる", !badEmail.ok && badEmail.errors.some((e) => e.includes("メールアドレス")));
  const badSlug = await createTenant(O, { ...input, name: "形の確認", slug: "Bad Slug!" }, mailer);
  check("識別名の形が正しくないと断られる", !badSlug.ok && badSlug.errors.some((e) => e.includes("識別名")));
  const noAdmin = await createTenant(O, { ...input, name: "形の確認", slug: "test-onboard-none", admins: [] }, mailer);
  check("管理者が0人だと断られる", !noAdmin.ok);
  const inUse = await createTenant(O, { ...input, name: "使用中のアドレス", slug: "test-onboard-inuse", admins: [{ name: "運営", email: "owner@onboard.test", role: "tenant_owner" }] }, mailer);
  check("運営・別の会社で使っているアドレスは断られる", !inUse.ok && inUse.errors.some((e) => e.includes("使われています")));
  check("断られたときは会社も作られない（まとめて取り消す）", Number(await one("select count(*)::int v from tenants where slug = 'test-onboard-inuse'")) === 0);
  const dbBad = await withDbContext(O.db, (tx) =>
    tx.execute(sql`select * from app.invite_tenant_admin(${res.tenantId}::uuid, 'bad address', 'x', 'tenant_owner', ${"c".repeat(32)}, 72)`)).then(() => true, () => false);
  check("DB の関数でもメールアドレスの形を確かめる", !dbBad);

  // ============================================================== 4. 追加招待・送り直し
  console.log("\n■ 管理者の追加招待・招待の送り直し");
  const add = await inviteTenantAdmin(O, res.tenantId, { name: "追加 次郎", email: "jiro@onboard-client.test", role: "tenant_admin" }, {}, mailer);
  check("管理者を追加で招待できる", add.ok && add.invite?.sent === true && sent.at(-1)?.to === "jiro@onboard-client.test");
  check("一覧の管理者が3人になる", (await listTenantAdmins(O)).filter((a) => a.tenantId === res.tenantId).length === 3);
  const re = await inviteTenantAdmin(O, res.tenantId, input.admins[0], { resend: true }, mailer);
  const t2 = tokenOf(sent.at(-1)!.text);
  check("招待を送り直せる（新しいリンク）", re.ok && t2 !== t1 && (await tokenUser(t2)) === taro);
  check("前に送ったリンクは使えなくなる", (await tokenUser(t1)) === undefined);
  check("送り直しも監査ログに残る", Number(await one("select count(*)::int v from audit_events where action = 'tenant.invite' and metadata->>'resend' = 'true'")) === 1);

  // ============================================================== 5. 停止・再開
  console.log("\n■ 停止中はログインできない");
  // 受講者とリンク（所有者で直接入れる）
  const member = await one("insert into members (partner_id, tenant_id, name, email, status) values ($1, $2, '受講 一郎', 'learner@onboard-client.test', 'active') returning id v", [partner, res.tenantId]);
  const hash = "e".repeat(64);
  await pg.query("insert into learner_link_tokens (partner_id, tenant_id, member_id, token_hash, expires_at) values ($1, $2, $3, $4, now() + interval '1 day')", [partner, res.tenantId, member, hash]);
  await pg.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) select id, 'tenant', $1, $2, 'tenant_owner', 'active' from auth.users where id = $3 on conflict do nothing", [partner, res.tenantId, taro]);
  const A = ten(taro, res.tenantId);
  check("稼働中：管理者はログインできる・自社が見える", !(await isLoginBlocked(taro)) && (await listTenantAccounts(A)).length === 1);
  check("稼働中：受講者のリンクは使える", (await one("select state v from app.peek_learner_link($1)", [hash])) === "valid");
  check("担当者は停止できない", !(await setTenantStatus(C, res.tenantId, "suspended")).ok);
  const sus = await setTenantStatus(O, res.tenantId, "suspended");
  check("運営が停止できる", sus.ok && (await one("select status v from tenants where id = $1", [res.tenantId])) === "suspended");
  check("停止中：管理者はログインできない（ログインの前に断る）", await isLoginBlocked(taro));
  check("停止中：ログイン済みの管理者にも何も見えない（RLS）", (await listTenantAccounts(A)).length === 0 &&
    (await withDbContext(A.db, (tx) => tx.execute<{ v: string | null }>(sql`select app.active_tenant_id()::text as v`))).rows[0].v === null);
  const susWrite = await withDbContext(A.db, (tx) => tx.execute(sql`update public.tenants set pass_rate = 50 where id = ${res.tenantId}::uuid`));
  check("停止中：管理者は自社の設定も変えられない", (susWrite as { rowCount?: number }).rowCount === 0);
  check("停止中：受講者のリンクは使えない", (await one("select state v from app.peek_learner_link($1)", [hash])) === "invalid" &&
    (await pg.query("select * from app.redeem_learner_link($1, $2)", [hash, "f".repeat(64)])).rows.length === 0);
  check("停止中：一覧では「停止中」と出る（運営）", (await listTenantAccounts(O)).find((x) => x.db_id === res.tenantId)?.status === "suspended");
  check("ほかの会社の管理者・運営は影響を受けない", !(await isLoginBlocked(users.oldAdmin)) && !(await isLoginBlocked(users.owner)));
  check("停止は監査ログに残る", (await audits("tenant.suspend")) === 1);
  check("同じ状態への変更は断る", !(await setTenantStatus(O, res.tenantId, "suspended")).ok);
  const resume = await setTenantStatus(O, res.tenantId, "active");
  check("再開すると、管理者も受講者もまた使える", resume.ok && !(await isLoginBlocked(taro)) && (await listTenantAccounts(A)).length === 1 &&
    (await one("select state v from app.peek_learner_link($1)", [hash])) === "valid");
  check("再開も監査ログに残る", (await audits("tenant.resume")) === 1);

  console.log(failures === 0 ? "\nすべて成功しました" : `\n${failures} 件失敗しました`);
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
