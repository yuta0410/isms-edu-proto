/**
 * RLS（行レベルの権限制御）とデータ分離の自動テスト。組み込みの Postgres（PGlite）で動く。
 *
 *   npm run db:test:rls
 *
 * マイグレーションとシードを入れた DB に、テスト用の管理者（A社・B社・閲覧のみ・OEM）を
 * 追加し、app_user ＋ set_config の文脈ごとに「見える行・書ける行」を確かめる。
 * 1つでも失敗すると終了コード 1。
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

const root = process.cwd();
let failures = 0;
const ok = (label: string) => console.log(`  ✔ ${label}`);
function ng(label: string, detail?: unknown) {
  failures++;
  console.log(`  ✘ ${label}${detail !== undefined ? `\n      ${String(detail)}` : ""}`);
}
function expectEq(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) ok(`${label}（${JSON.stringify(actual)}）`);
  else ng(label, `期待 ${JSON.stringify(expected)} / 実際 ${JSON.stringify(actual)}`);
}

/** public の表（tenant_id を持つもの） */
const TENANT_TABLES = [
  "memberships", "members", "groups", "group_members", "courses", "course_versions", "slides",
  "quizzes", "policies", "policy_rules", "deliveries", "delivery_targets", "enrollments",
  "learning_events", "evidence_reports", "audit_events", "mail_logs", "ai_generations"];

type Ctx = { userId?: string; partnerId?: string; tenantId?: string; memberId?: string };

async function main() {
  const db = new PGlite();
  await migrate(drizzle(db), { migrationsFolder: join(root, "db", "migrations") });
  await db.exec(readFileSync(join(root, "db", "seed.sql"), "utf8"));

  const one = async <T = string>(sql: string, params: unknown[] = []) =>
    (await db.query<{ v: T }>(sql, params)).rows[0]?.v as T;
  const partner = await one("select id v from partners where slug = 'demo'");
  const tenantA = await one("select id v from tenants where slug = 'smart-flow'");
  const tenantB = await one("select id v from tenants where slug = 'chiyoda'");

  // --- テスト用の管理者（所有者ロールで作る）
  const users = {
    adminA: "00000000-0000-4000-8000-00000000000a",
    adminB: "00000000-0000-4000-8000-00000000000b",
    viewerA: "00000000-0000-4000-8000-00000000000c",
    oem: "00000000-0000-4000-8000-00000000000d",
    stranger: "00000000-0000-4000-8000-00000000000e",
    oemOwner: "00000000-0000-4000-8000-00000000000f",
  };
  for (const [name, id] of Object.entries(users)) {
    await db.query("insert into auth.users (id, name, email) values ($1, $2, $3)", [id, name, `${name}@test.example`]);
  }
  const mem = (user: string, scope: string, p: string | null, t: string | null, role: string) =>
    db.query(
      "insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')",
      [user, scope, p, t, role],
    );
  await mem(users.adminA, "tenant", partner, tenantA, "tenant_admin");
  await mem(users.adminB, "tenant", partner, tenantB, "tenant_admin");
  await mem(users.viewerA, "tenant", partner, tenantA, "tenant_viewer");
  await mem(users.oem, "partner", partner, null, "partner_consultant");
  await mem(users.oemOwner, "partner", partner, null, "partner_owner");
  // A社の規定を1件だけ OEM に共有する
  await db.query(
    "update policies set shared_with_partner = true where id = (select id from policies where tenant_id = $1 limit 1)",
    [tenantA]);

  // 受講者：A社で受講記録が2件以上ある人と、B社の受講記録
  const learnerA = await one(`select member_id v from enrollments where tenant_id = $1
                               group by member_id having count(*) >= 2 limit 1`, [tenantA]);
  const otherEnrollmentA = await one(
    "select id v from enrollments where tenant_id = $1 and member_id <> $2 limit 1", [tenantA, learnerA]);
  const ownEnrollmentA = await one("select id v from enrollments where member_id = $1 limit 1", [learnerA]);

  const totalDeliveries = Number(await one("select count(*)::int v from deliveries"));

  // 所有者から見た正解
  const truth = async (table: string, tenant: string) =>
    Number(await one(`select count(*)::int v from ${table} where tenant_id = $1`, [tenant]));

  /** 文脈を付けて app_user で実行し、最後に必ず rollback する */
  async function as<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
    await db.exec("begin; set local role app_user;");
    try {
      await db.query(
        `select set_config('app.user_id', $1, true), set_config('app.partner_id', $2, true),
                set_config('app.tenant_id', $3, true), set_config('app.member_id', $4, true)`,
        [ctx.userId ?? "", ctx.partnerId ?? "", ctx.tenantId ?? "", ctx.memberId ?? ""]);
      return await fn();
    } finally {
      await db.exec("rollback");
    }
  }
  /** as() と同じだが、成功したら確定する（発行・ログインの結果を次の確認で使うため） */
  async function asCommit<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
    await db.exec("begin; set local role app_user;");
    try {
      await db.query(
        `select set_config('app.user_id', $1, true), set_config('app.partner_id', $2, true),
                set_config('app.tenant_id', $3, true), set_config('app.member_id', $4, true)`,
        [ctx.userId ?? "", ctx.partnerId ?? "", ctx.tenantId ?? "", ctx.memberId ?? ""]);
      const r = await fn();
      await db.exec("commit");
      return r;
    } catch (e) {
      await db.exec("rollback");
      throw e;
    }
  }
  const count = async (sql: string, params: unknown[] = []) => Number(await one(`select count(*)::int v from (${sql}) x`, params));
  /** 例外になれば true（RLS の WITH CHECK 違反など） */
  async function rejects(sql: string, params: unknown[] = []) {
    try {
      await db.exec("savepoint s");
      await db.query(sql, params);
      await db.exec("release savepoint s");
      return false;
    } catch {
      await db.exec("rollback to savepoint s");
      return true;
    }
  }
  const affected = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).affectedRows ?? 0;

  // ---------------------------------------------------------------------------
  console.log("■ 構造：RLS の有効化・FORCE・ポリシーのない表");
  const loose = await db.query<{ relname: string; enabled: boolean; forced: boolean; policies: number }>(`
    select c.relname, c.relrowsecurity enabled, c.relforcerowsecurity forced,
           (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) policies
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and (not c.relrowsecurity or not c.relforcerowsecurity
            or (not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
                and has_table_privilege('app_user', c.oid, 'select, insert, update, delete')))`);
  if (loose.rows.length === 0) ok("public の全表で RLS が有効・FORCE 済み・ポリシーあり（関数経由だけの表は app_user の権限なし）");
  else ng("RLS の設定漏れ", loose.rows.map((r) => `${r.relname}(enabled=${r.enabled}, force=${r.forced}, policies=${r.policies})`).join(", "));

  // ---------------------------------------------------------------------------
  for (const [label, user, mine, other] of [
    ["A社の管理者", users.adminA, tenantA, tenantB],
    ["B社の管理者", users.adminB, tenantB, tenantA],
  ] as const) {
    console.log(`■ ${label}：他社の行が0件、自社の行は全件`);
    await as({ userId: user, partnerId: partner, tenantId: mine }, async () => {
      const leaks: string[] = [];
      const short: string[] = [];
      for (const t of TENANT_TABLES) {
        const seenOther = await count(`select 1 from ${t} where tenant_id = $1`, [other]);
        if (seenOther > 0) leaks.push(`${t}:${seenOther}`);
      }
      for (const t of ["members", "groups", "group_members", "deliveries", "delivery_targets", "enrollments", "learning_events", "policies", "policy_rules"]) {
        const seen = await count(`select 1 from ${t} where tenant_id = $1`, [mine]);
        short.push(`${t}:${seen}`);
      }
      if (leaks.length === 0) ok(`他社の行は全表で0件（${TENANT_TABLES.length}表）`);
      else ng("他社の行が見えた", leaks.join(", "));
      console.log(`    自社で見える件数 ${short.join(" ")}`);
    });
  }
  // 自社の件数が所有者から見た件数と一致するか（見落としがないか）
  for (const t of ["members", "enrollments", "learning_events", "deliveries"]) {
    const expected = await truth(t, tenantA);
    const seen = await as({ userId: users.adminA, partnerId: partner, tenantId: tenantA },
      () => count(`select 1 from ${t}`));
    expectEq(`A社の管理者が見る ${t} の件数 ＝ A社の全件`, seen, expected);
  }

  console.log("■ 文脈のなりすまし");
  expectEq("A社の管理者が tenant_id に B社を入れる → B社の受講者は0件",
    await as({ userId: users.adminA, partnerId: partner, tenantId: tenantB }, () => count("select 1 from members")), 0);
  expectEq("所属のないユーザーが A社を指定 → 0件",
    await as({ userId: users.stranger, partnerId: partner, tenantId: tenantA }, () => count("select 1 from members")), 0);
  expectEq("user_id なしで A社を指定 → 0件",
    await as({ tenantId: tenantA }, () => count("select 1 from members")), 0);
  expectEq("A社の管理者が partner_id だけ指定（OEM のふり）→ 企業は0件",
    await as({ userId: users.adminA, partnerId: partner }, () => count("select 1 from tenants")), 0);
  expectEq("受講者IDに B社を指定し tenant_id は A社 → 受講者は0件",
    await as({ memberId: await one("select id v from members where tenant_id = $1 limit 1", [tenantB]), tenantId: tenantA },
      () => count("select 1 from members")), 0);

  console.log("■ 書き込み");
  await as({ userId: users.adminA, partnerId: partner, tenantId: tenantA }, async () => {
    expectEq("A社の管理者が B社に受講者を追加 → 拒否",
      await rejects("insert into members (partner_id, tenant_id, name) values ($1, $2, 'x')", [partner, tenantB]), true);
    expectEq("A社の管理者が B社の受講者を更新 → 0行",
      await affected("update members set name = 'x' where tenant_id = $1", [tenantB]), 0);
    expectEq("A社の管理者が B社の受講記録を削除 → 0行",
      await affected("delete from enrollments where tenant_id = $1", [tenantB]), 0);
    expectEq("A社の管理者が自社に受講者を追加 → 成功",
      await rejects("insert into members (partner_id, tenant_id, name) values ($1, $2, 'テスト')", [partner, tenantA]), false);
    expectEq("A社の管理者が B社の管理者を作る → 拒否",
      await rejects(`insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status)
                     values ($1, 'tenant', $2, $3, 'tenant_admin', 'active')`, [users.stranger, partner, tenantB]), true);
    expectEq("A社の管理者が標準教材を書き換える → 0行",
      await affected("update courses set title = 'x' where scope = 'standard'"), 0);
  });
  await as({ userId: users.viewerA, partnerId: partner, tenantId: tenantA }, async () => {
    expectEq("閲覧のみ（tenant_viewer）は自社の受講者を読める",
      (await count("select 1 from members")) > 0, true);
    expectEq("閲覧のみ（tenant_viewer）が受講者を追加 → 拒否",
      await rejects("insert into members (partner_id, tenant_id, name) values ($1, $2, 'x')", [partner, tenantA]), true);
    expectEq("閲覧のみ（tenant_viewer）が受講者を更新 → 0行",
      await affected("update members set name = 'x'"), 0);
  });

  console.log("■ OEM（パートナー担当）：企業・配信・教材は見えるが、個人の行は0件");
  await as({ userId: users.oem, partnerId: partner }, async () => {
    expectEq("企業", await count("select 1 from tenants"), 3);
    expectEq("配信", await count("select 1 from deliveries"), totalDeliveries);
    for (const t of ["members", "group_members", "enrollments", "learning_events", "evidence_reports"]) {
      expectEq(`${t}（個人の行）`, await count(`select 1 from ${t}`), 0);
    }
    expectEq("社内規定は共有を許可された1件だけ", await count("select 1 from policies"), 1);
    const summary = await db.query<{ target_count: number; completed_count: number }>(
      "select target_count, completed_count from app.partner_delivery_summary()");
    expectEq("集計関数で配信ごとの人数を得られる（配信数）", summary.rows.length, 8);
    expectEq("集計の合計（対象人数）", summary.rows.reduce((a, r) => a + r.target_count, 0), 220);
    expectEq("OEM がテナントの受講者を追加 → 拒否",
      await rejects("insert into members (partner_id, tenant_id, name) values ($1, $2, 'x')", [partner, tenantA]), true);
  });
  expectEq("所属のないユーザーは集計関数でも0件",
    await as({ userId: users.stranger, partnerId: partner }, () => count("select * from app.partner_delivery_summary()")), 0);

  console.log("■ 受講者本人");
  const ownCount = Number(await one("select count(*)::int v from enrollments where member_id = $1", [learnerA]));
  await as({ memberId: learnerA, tenantId: tenantA }, async () => {
    expectEq("見える受講者は自分だけ", await count("select 1 from members"), 1);
    expectEq("見える受講記録は自分の分だけ", await count("select 1 from enrollments"), ownCount);
    expectEq("見える配信は自分が対象のものだけ", await count("select 1 from deliveries"), ownCount);
    expectEq("他社の行は0件", await count("select 1 from members where tenant_id = $1", [tenantB]), 0);
    expectEq("教材（標準）は読める", (await count("select 1 from slides")) > 0, true);
    expectEq("自分の学習ログでも直接は追記できない（関数から：T08）",
      await rejects(`insert into learning_events (partner_id, tenant_id, enrollment_id, event_type, slide_index, duration_sec)
                     values ($1, $2, $3, 'slide_view', 1, 30)`, [partner, tenantA, ownEnrollmentA]), true);
    expectEq("自分の受講記録でも直接は更新できない → 0行（関数から：T08）",
      await affected("update enrollments set status = 'completed', completed_at = now() where id = $1", [ownEnrollmentA]), 0);
    expectEq("他人の受講記録に学習ログを追記 → 拒否",
      await rejects(`insert into learning_events (partner_id, tenant_id, enrollment_id, event_type)
                     values ($1, $2, $3, 'slide_view')`, [partner, tenantA, otherEnrollmentA]), true);
    expectEq("他人の受講記録を更新 → 0行",
      await affected("update enrollments set last_slide_index = 1 where id = $1", [otherEnrollmentA]), 0);
  });

  // ---------------------------------------------------------------------------
  console.log("■ 受講者のログインリンクとログイン状態（T06）");
  const hash = () => randomBytes(32).toString("hex");
  const learnerB = await one("select member_id v from enrollments where tenant_id = $1 limit 1", [tenantB]);
  const ownDeliveryA = await one("select delivery_id v from enrollments where id = $1", [ownEnrollmentA]);
  const notMineDeliveryA = await one(
    "select id v from deliveries where tenant_id = $1 and id not in (select delivery_id from enrollments where member_id = $2) limit 1",
    [tenantA, learnerA]);
  const issue = (ctx: Ctx, member: string, delivery: string | null, h = hash()) =>
    asCommit(ctx, () => rejects("select app.issue_learner_link($1, $2, $3)", [member, delivery, h]));
  const adminCtxA = { userId: users.adminA, partnerId: partner, tenantId: tenantA };
  const linkA = hash();
  expectEq("A社の管理者が自社の受講者に配信つきリンクを発行 → 成功", await issue(adminCtxA, learnerA, ownDeliveryA, linkA), false);
  const due = await db.query<{ ok: boolean }>(
    `select l.expires_at = case when ((d.due_on + 1)::timestamp at time zone 'Asia/Tokyo') > now()
                                then ((d.due_on + 1)::timestamp at time zone 'Asia/Tokyo')
                                else l.created_at + interval '14 days' end as ok
       from learner_link_tokens l join deliveries d on d.id = l.delivery_id where l.token_hash = $1`, [linkA]);
  expectEq("有効期限は受講期限の日の終わり（過ぎていれば14日）", due.rows[0]?.ok, true);
  const plain = hash();
  await issue(adminCtxA, learnerA, null, plain);
  expectEq("配信なしのリンクは14日",
    await one("select (expires_at = created_at + interval '14 days') v from learner_link_tokens where token_hash = $1", [plain]), true);
  expectEq("A社の管理者が B社の受講者に発行 → 拒否", await issue(adminCtxA, learnerB, null), true);
  expectEq("閲覧のみの管理者が発行 → 拒否", await issue({ userId: users.viewerA, partnerId: partner, tenantId: tenantA }, learnerA, null), true);
  expectEq("OEM が発行 → 拒否", await issue({ userId: users.oem, partnerId: partner }, learnerA, null), true);
  expectEq("対象でない配信のリンク → 拒否", await issue(adminCtxA, learnerA, notMineDeliveryA), true);
  expectEq("文脈なし（ログイン前）で発行 → 拒否", await issue({}, learnerA, null), true);

  const peek = (h: string) =>
    as({}, async () => (await db.query<{ state: string; member_name: string | null }>(
      "select * from app.peek_learner_link($1)", [h])).rows[0] ?? null);
  const redeem = (h: string, sess = hash()) =>
    asCommit({}, async () => (await db.query<{ member_id: string; tenant_id: string }>(
      "select * from app.redeem_learner_link($1, $2)", [h, sess])).rows);
  const resolve = (sess: string) =>
    asCommit({}, async () => (await db.query<{ member_id: string }>("select * from app.resolve_learner_session($1)", [sess])).rows);
  expectEq("リンクを開いただけ（確認）では使用済みにならない", [(await peek(linkA))?.state, (await peek(linkA))?.state], ["valid", "valid"]);
  expectEq("存在しないリンク → 0件", await peek(hash()), null);
  const sessA = hash();
  const first = await redeem(linkA, sessA);
  expectEq("「受講を始める」で本人としてログインできる", first.map((r) => [r.member_id, r.tenant_id]), [[learnerA, tenantA]]);
  expectEq("同じリンクの2回目 → 使えない", (await redeem(linkA)).length, 0);
  expectEq("使ったリンクの状態は「使用済み」・名前は出さない", [(await peek(linkA))?.state, (await peek(linkA))?.member_name], ["used", null]);
  expectEq("ログイン状態から本人が分かる", (await resolve(sessA)).map((r) => r.member_id), [learnerA]);
  expectEq("でたらめな Cookie → 0件", (await resolve(hash())).length, 0);
  expectEq("ログイン状態は30日",
    await one("select (expires_at = created_at + interval '30 days') v from learner_sessions where token_hash = $1", [sessA]), true);

  await db.query("update learner_link_tokens set expires_at = now() - interval '1 second' where token_hash = $1", [plain]);
  expectEq("期限切れのリンク → 状態は「期限切れ」で使えない", [(await peek(plain))?.state, (await redeem(plain)).length], ["expired", 0]);

  await db.query("update members set status = 'inactive' where id = $1", [learnerA]);
  expectEq("無効にした受講者はログイン状態も使えない", (await resolve(sessA)).length, 0);
  await db.query("update members set status = 'active' where id = $1", [learnerA]);
  await asCommit({}, () => db.query("select app.revoke_learner_session($1)", [sessA]));
  expectEq("ログアウトした後は使えない", (await resolve(sessA)).length, 0);

  await db.query("update members set email = 'learner-a@t06.example' where id = $1", [learnerA]);
  const byEmail = (email: string) =>
    asCommit({}, async () => (await db.query<{ tenant_name: string }>(
      "select * from app.issue_learner_links_by_email($1, $2, 100)", [email, [hash(), hash()]])).rows);
  expectEq("メールアドレスで再発行（大文字でも一致）", (await byEmail(" Learner-A@T06.example ")).length, 1);
  expectEq("2分以内の再依頼は発行しない", (await byEmail("learner-a@t06.example")).length, 0);
  expectEq("登録のないアドレス → 0件", (await byEmail("nobody@t06.example")).length, 0);
  expectEq("文脈なしでは表を直接読めない", await as({}, () => rejects("select * from learner_link_tokens")), true);

  // ---------------------------------------------------------------------------
  console.log("■ メールの送信履歴・1日の上限・自動リマインド（T07）");
  const memberA2 = await one("select id v from members where tenant_id = $1 and id <> $2 and status <> 'inactive' limit 1", [tenantA, learnerA]);
  await db.query("update members set email = 'learner-a2@t07.example' where id = $1", [memberA2]);
  const insLog = (status: string) =>
    rejects("insert into mail_logs (partner_id, tenant_id, member_id, kind, to_address, status) values ($1, $2, $3, 'manual_reminder', 'x@t07.example', $4)",
      [partner, tenantA, memberA2, status]);
  expectEq("A社の管理者が自社の送信履歴を追加 → 成功", await asCommit(adminCtxA, () => insLog("sent")), false);
  expectEq("閲覧のみの管理者が追加 → 拒否",
    await as({ userId: users.viewerA, partnerId: partner, tenantId: tenantA }, () => insLog("sent")), true);
  expectEq("B社の管理者から A社の送信履歴 → 0件",
    await as({ userId: users.adminB, partnerId: partner, tenantId: tenantB }, () => count("select 1 from mail_logs")), 0);
  expectEq("OEM から送信履歴 → 0件（受講者個人の行）",
    await as({ userId: users.oem, partnerId: partner }, () => count("select 1 from mail_logs")), 0);
  expectEq("送信履歴の書き換え → 拒否", await as(adminCtxA, () => rejects("update mail_logs set status = 'failed'")), true);
  await db.exec("begin");
  expectEq("所有者でも送信履歴は削除できない", await rejects("delete from mail_logs"), true);
  await db.exec("rollback");
  const sentToday = () => as({}, () => one<number>("select app.mail_sent_today() v"));
  const before = await sentToday();
  expectEq("今日の送信数は全社の合計で数える（ログイン前でも数だけ分かる）", before >= 2, true); // T06 の再発行1通＋上の1通

  expectEq("上限に達していれば再発行のリンクを出さない",
    await asCommit({}, async () => (await db.query("select * from app.issue_learner_links_by_email($1, $2, $3)",
      ["learner-a2@t07.example", [hash()], before])).rows.length), 0);
  expectEq("上限で送れなかったことを履歴に残す",
    await one("select count(*)::int v from mail_logs where member_id = $1 and status = 'skipped_quota'", [memberA2]), 1);

  // 自動リマインド：A社の配信を「期限2日後・3日前に配信済み」にして、learnerA（未修了）と memberA2 を対象にする
  const remindDelivery = ownDeliveryA;
  await db.query("update enrollments set status = 'not_started', completed_at = null where delivery_id = $1 and member_id = $2",
    [remindDelivery, learnerA]);
  await db.query(`update deliveries set due_on = (now() at time zone 'Asia/Tokyo')::date + 2, auto_remind = true, status = 'active',
                   distributed_at = now() - interval '3 days' where id = $1`, [remindDelivery]);
  await db.query(`insert into enrollments (partner_id, tenant_id, delivery_id, member_id) values ($1, $2, $3, $4)
                  on conflict (delivery_id, member_id) do update set status = 'not_started', completed_at = null`,
    [partner, tenantA, remindDelivery, memberA2]);
  const prepare = (limit: number) =>
    asCommit({}, async () => (await db.query<{ token_hash: string; member_id: string; delivery_id: string }>(
      "select * from app.prepare_auto_reminders($1, $2)", [limit, Array.from({ length: 50 }, hash)])).rows
      .filter((r) => r.delivery_id === remindDelivery));
  const limitNow = (await sentToday()) + 1; // 残り1通だけ
  const firstRun = await prepare(limitNow);
  expectEq("残り枠の分だけリマインドする（1通）", firstRun.length, 1);
  expectEq("枠を超えた分は skipped_quota を記録",
    Number(await one("select count(*)::int v from mail_logs where delivery_id = $1 and kind = 'auto_reminder' and status = 'skipped_quota'", [remindDelivery])) >= 1, true);
  const rec = await asCommit({}, () => one<number>("select app.record_auto_reminder_results($1) v",
    [JSON.stringify([...firstRun.map((r) => ({ token_hash: r.token_hash, status: "sent", provider_id: "test" })),
                     { token_hash: hash(), status: "sent" }])]));
  expectEq("送信結果の記録（発行していないリンクの行は無視）", rec, 1);
  const secondRun = await prepare(1000);
  expectEq("送った人には2回目を送らない（ほかの未修了者には送る）",
    [secondRun.length > 0, secondRun.some((r) => r.member_id === firstRun[0].member_id)], [true, false]);
  await asCommit({}, () => db.query("select app.record_auto_reminder_results($1)",
    [JSON.stringify(secondRun.map((r) => ({ token_hash: r.token_hash, status: "sent" })))]));
  expectEq("全員に送った後は対象なし", (await prepare(1000)).length, 0);
  await db.query("update enrollments set status = 'not_started', completed_at = null where delivery_id = $1 and member_id = $2", [remindDelivery, learnerA]);
  await db.query(`update deliveries set distributed_at = now() where id = $1`, [remindDelivery]);
  expectEq("配信した翌日までは送らない", (await prepare(1000)).length, 0);

  // ---------------------------------------------------------------------------
  console.log("■ 受講記録・学習ログ（T08）");
  await db.query("update tenants set pass_rate = 100 where id = $1", [tenantA]); // T08 は全問正解を合格として確かめる（T11 で戻す）
  const t8 = (await db.query<{ delivery_id: string; member_id: string; enrollment_id: string; n: number; keys: number[] }>(`
    select e.delivery_id, e.member_id, e.id as enrollment_id,
           (select count(*)::int from slides s where s.course_version_id = d.course_version_id) as n,
           (select array_agg(q.answer_index::int order by q.position) from quizzes q where q.course_version_id = d.course_version_id) as keys
      from enrollments e join deliveries d on d.id = e.delivery_id
     where e.tenant_id = $1 and d.status = 'active' and e.status = 'not_started'
       and exists (select 1 from quizzes q where q.course_version_id = d.course_version_id)
     limit 1`, [tenantA])).rows[0];
  const otherDeliveryT8 = await one(
    "select delivery_id v from enrollments where tenant_id = $1 and delivery_id not in (select delivery_id from enrollments where member_id = $2) limit 1",
    [tenantA, t8.member_id]);
  await as({ memberId: t8.member_id, tenantId: tenantA }, async () => {
    const slide = (i: number, sec = 20) =>
      db.query<{ last_slide_index: number; viewed_count: number; slide_count: number }>(
        "select * from app.learner_record_slide($1, $2, $3)", [t8.delivery_id, i, sec]);
    const submit = (answers: number[]) =>
      db.query<{ correct_count: number; question_count: number; passed: boolean; completed_at: Date | null }>(
        "select * from app.learner_submit_quiz($1, $2::int[])", [t8.delivery_id, answers]);
    const first = await slide(1, 99999);
    expectEq("1枚目を見る → 閲覧1枚", [first.rows[0].viewed_count, first.rows[0].slide_count], [1, t8.n]);
    expectEq("受講開始の記録",
      [await one("select status v from enrollments where id = $1", [t8.enrollment_id]),
       await count("select 1 from learning_events where enrollment_id = $1 and event_type = 'course_start'", [t8.enrollment_id])],
      ["in_progress", 1]);
    expectEq("滞在秒数は1800秒までに丸める",
      Number(await one("select max(duration_sec)::int v from learning_events where enrollment_id = $1", [t8.enrollment_id])), 1800);
    expectEq("存在しないスライド番号 → 拒否", await rejects("select app.learner_record_slide($1, $2, 10)", [t8.delivery_id, t8.n + 1]), true);
    expectEq("自分が対象でない配信 → 拒否", await rejects("select app.learner_record_slide($1, 1, 10)", [otherDeliveryT8]), true);
    expectEq("全スライドを見る前のテスト → 拒否",
      await rejects("select app.learner_submit_quiz($1, $2::int[])", [t8.delivery_id, t8.keys]), true);
    for (let i = 2; i <= t8.n; i++) await slide(i);
    expectEq("回答の数が合わない → 拒否",
      await rejects("select app.learner_submit_quiz($1, $2::int[])", [t8.delivery_id, t8.keys.slice(1)]), true);
    const wrong = t8.keys.map((k, i) => (i === 0 ? (k + 1) % 2 : k));
    const r1 = (await submit(wrong)).rows[0];
    expectEq("1問まちがえる → 不合格・修了にならない", [r1.passed, r1.completed_at], [false, null]);
    expectEq("不合格のときの正答率と受験回数",
      (await db.query("select status, score_rate, attempt_count from enrollments where id = $1", [t8.enrollment_id])).rows[0],
      { status: "in_progress", score_rate: Math.round((100 * (t8.keys.length - 1)) / t8.keys.length), attempt_count: 1 });
    const r2 = (await submit(t8.keys)).rows[0];
    expectEq("全問正解 → 合格・修了", [r2.passed, r2.completed_at !== null], [true, true]);
    expectEq("修了の記録",
      (await db.query("select status, score_rate, attempt_count, passed from enrollments where id = $1", [t8.enrollment_id])).rows[0],
      { status: "completed", score_rate: 100, attempt_count: 2, passed: true });
    expectEq("回答は1問ずつ正誤つきで残る",
      await count("select 1 from learning_events where enrollment_id = $1 and event_type = 'quiz_answer'", [t8.enrollment_id]),
      t8.keys.length * 2);
    const r3 = (await submit(wrong)).rows[0];
    expectEq("修了後に受け直して間違えても修了日時・合否は変わらない",
      [r3.completed_at?.toISOString(), (await db.query("select status, passed from enrollments where id = $1", [t8.enrollment_id])).rows[0]],
      [r2.completed_at?.toISOString(), { status: "completed", passed: true }]);
  });
  await as({ userId: users.adminA, partnerId: partner, tenantId: tenantA }, async () => {
    expectEq("管理者は受講者の関数を使えない（受講者として確認できない）",
      await rejects("select app.learner_record_slide($1, 1, 10)", [t8.delivery_id]), true);
  });

  // ---------------------------------------------------------------------------
  console.log("■ 合格基準・カテゴリ・契約項目の保護（T11）");
  await db.query("update tenants set pass_rate = 50 where id = $1", [tenantA]);
  const t11 = (await db.query<{ delivery_id: string; member_id: string; version_id: string; n: number; keys: number[] }>(`
    select e.delivery_id, e.member_id, d.course_version_id as version_id,
           (select count(*)::int from slides s where s.course_version_id = d.course_version_id) as n,
           (select array_agg(q.answer_index::int order by q.position) from quizzes q where q.course_version_id = d.course_version_id) as keys
      from enrollments e join deliveries d on d.id = e.delivery_id
     where e.tenant_id = $1 and d.status = 'active' and e.status <> 'completed' and e.member_id <> $2
       and (select count(*) from quizzes q where q.course_version_id = d.course_version_id) >= 2
     limit 1`, [tenantA, t8.member_id])).rows[0];
  // 1問目の選択肢ごとの解説を入れておく
  await db.query(`update quizzes set option_explanations = array(select '解説' || g from generate_series(1, cardinality(options)) g)
                   where course_version_id = $1 and position = (select min(position) from quizzes where course_version_id = $1)`, [t11.version_id]);
  type Fb = { correct: boolean; chosen_explanation: string | null; answer_index?: number; explanation?: string | null };
  await as({ memberId: t11.member_id, tenantId: tenantA }, async () => {
    for (let i = 1; i <= t11.n; i++) await db.query("select app.learner_record_slide($1, $2, 20)", [t11.delivery_id, i]);
    const submit = async (answers: number[]) =>
      (await db.query<{ correct_count: number; question_count: number; passed: boolean; pass_rate: number; feedback: Fb[] }>(
        "select * from app.learner_submit_quiz($1, $2::int[])", [t11.delivery_id, answers])).rows[0];
    const wrongAt = (idx: number[]) => t11.keys.map((k, i) => (idx.includes(i) ? (k + 1) % 2 : k));
    const total = t11.keys.length;
    // 合格基準 60% を下回るまで間違える
    let wrongIdx: number[] = [];
    for (let k = 1; k <= total; k++) { if ((total - k) * 100 < 50 * total) { wrongIdx = Array.from({ length: k }, (_, i) => i); break; } }
    const f = await submit(wrongAt(wrongIdx));
    expectEq("合格基準（50%）に届かない → 不合格", [f.passed, f.pass_rate], [false, 50]);
    expectEq("不合格のときは正解・全体の解説を返さない（○×と選んだ選択肢の解説だけ）",
      [f.feedback.length, f.feedback.some((x) => "answer_index" in x || "explanation" in x), f.feedback[0].correct, f.feedback[0].chosen_explanation],
      [total, false, false, `解説${wrongAt(wrongIdx)[0] + 1}`]);
    const p = await submit(wrongAt([0]));
    const expectPass = (total - 1) * 100 >= 50 * total;
    expectEq(`1問だけ間違える（${total - 1}/${total}）→ 50% 以上なら合格`, p.passed, expectPass);
    if (expectPass) {
      expectEq("合格のときは正解と解説を返す", [typeof p.feedback[1].answer_index, p.feedback[0].answer_index], ["number", t11.keys[0]]);
    }
    expectEq("正答率は実際の値で残る（100 にしない）",
      Number(await one("select score_rate v from enrollments where delivery_id = $1 and member_id = $2", [t11.delivery_id, t11.member_id])),
      Math.round((100 * (total - 1)) / total));
    expectEq("回答の記録に合格基準が残る",
      Number(await one("select (payload->>'pass_rate')::int v from learning_events where event_type = 'quiz_submit' and enrollment_id = (select id from enrollments where delivery_id = $1 and member_id = $2) order by occurred_at desc limit 1", [t11.delivery_id, t11.member_id])),
      50);
  });
  await db.query("update tenants set pass_rate = 80 where id = $1", [tenantA]);
  await db.query("begin");
  expectEq("決まったカテゴリ以外 → 拒否",
    await rejects("update quizzes set category = 'other' where course_version_id = $1", [t11.version_id]), true);
  await db.query("rollback");
  expectEq("決まったカテゴリ → 保存できる",
    await affected("update quizzes set category = 'phishing' where course_version_id = $1", [t11.version_id]) > 0, true);
  // プランの変更の確認用に、2つ目のプランを所有者で足す（0015。今の本物のプランはモニターだけ）
  await db.query("insert into plans (code, name) values ('rls-test', 'RLS確認用') on conflict do nothing");
  await as({ userId: users.adminA, partnerId: partner, tenantId: tenantA }, async () => {
    expectEq("会社の管理者が合格基準を変える → 1行", await affected("update tenants set pass_rate = 100 where id = $1", [tenantA]), 1);
    expectEq("会社の管理者がプランを変える → 拒否", await rejects("update tenants set plan_code = 'rls-test' where id = $1", [tenantA]), true);
    expectEq("会社の管理者が状態を変える（trial にして上限を増やす）→ 拒否", await rejects("update tenants set status = 'trial' where id = $1", [tenantA]), true);
  });
  await as({ userId: users.viewerA, partnerId: partner, tenantId: tenantA }, async () => {
    expectEq("閲覧のみの権限で合格基準を変える → 0行", await affected("update tenants set pass_rate = 50 where id = $1", [tenantA]), 0);
  });
  // 会社の変更（プラン・状態）は運営＝パートナーの管理者だけ（0020）
  await as({ userId: users.oem, partnerId: partner }, async () => {
    expectEq("パートナーの担当者はプランを変えられない → 0行", await affected("update tenants set plan_code = 'rls-test' where id = $1", [tenantA]), 0);
    expectEq("パートナーの担当者は会社を作れない → 拒否",
      await rejects("insert into tenants (partner_id, slug, display_name) values ($1, 'rls-new', 'x')", [partner]), true);
  });
  await as({ userId: users.oemOwner, partnerId: partner }, async () => {
    expectEq("運営（パートナーの管理者）はプランを変えられる", await affected("update tenants set plan_code = 'rls-test' where id = $1", [tenantA]), 1);
  });

  // ---------------------------------------------------------------------------
  console.log("■ 教材生成の履歴と月の上限（T09）");
  const adminCtx = { userId: users.adminA, partnerId: partner, tenantId: tenantA };
  const start = (ctx: Ctx, limit = 100, burst = 100) =>
    asCommit(ctx, async () =>
      (await db.query<{ id: string }>("select app.start_ai_generation('テスト', 'model-x', $1, $2, 10) as id", [limit, burst])).rows[0].id);
  const startRejects = (ctx: Ctx, limit = 100, burst = 100) =>
    as(ctx, () => rejects("select app.start_ai_generation('テスト', 'model-x', $1, $2, 10)", [limit, burst]));
  const finish = (ctx: Ctx, id: string, status = "succeeded") =>
    asCommit(ctx, async () =>
      (await db.query<{ ok: boolean }>("select app.finish_ai_generation($1, $2, 'model-y', 1, 100, 200, 1500, null) as ok", [id, status])).rows[0].ok);
  const g1 = await start(adminCtx);
  expectEq("会社の管理者が生成を始める → 実行中の行ができる",
    await one("select status v from ai_generations where id = $1", [g1]), "running");
  expectEq("実行中の生成があるときに同じ会社で始める → 拒否", await startRejects(adminCtx), true);
  expectEq("ほかの人が結果を書き込む → 書き込まれない", await finish({ userId: users.adminB, partnerId: partner, tenantId: tenantB }, g1), false);
  expectEq("本人が結果を書き込む → 成功", await finish(adminCtx, g1), true);
  expectEq("結果は1回だけ（2回目は書き込まれない）", await finish(adminCtx, g1, "failed"), false);
  expectEq("書き込んだ結果", (await db.query("select status, model, input_tokens, output_tokens from ai_generations where id = $1", [g1])).rows[0],
    { status: "succeeded", model: "model-y", input_tokens: 100, output_tokens: 200 });
  // 会社の月の上限は契約プランの値（0015）。アプリが渡す上限（第3引数）は会社では使わない
  const setMonitorLimit = (n: number | null) =>
    db.query("update plan_features set monthly_limit = $1 where plan_code = 'monitor' and feature = 'deck_generate'", [n]);
  await setMonitorLimit(1);
  expectEq("今月の上限（プランで1回）に達したら始められない", await startRejects(adminCtx, 100), true);
  expectEq("上限は差し込み（deck_customize）にも同じ回数で効く", await as(adminCtx, () =>
    rejects("select app.start_ai_generation('テスト', 'model-x', 100, 100, 10, 'deck_customize')")), true);
  await setMonitorLimit(2);
  const g2 = await start(adminCtx, 0);
  await setMonitorLimit(100);
  await finish(adminCtx, g2, "failed");
  expectEq("失敗した生成は回数に数えない", Number(await one("select app.ai_generations_this_month($1, $2) v", [partner, tenantA])), 1);
  expectEq("同じ人が短時間に続けて生成 → 拒否", await startRejects(adminCtx, 100, 2), true);
  expectEq("閲覧のみの権限 → 拒否", await startRejects({ userId: users.viewerA, partnerId: partner, tenantId: tenantA }), true);
  expectEq("所属のない人 → 拒否", await startRejects({ userId: users.stranger, partnerId: partner, tenantId: tenantA }), true);
  const g3 = await start({ userId: users.oem, partnerId: partner });
  await finish({ userId: users.oem, partnerId: partner }, g3);
  expectEq("OEM の生成は会社を指定しない行になる", await one("select tenant_id v from ai_generations where id = $1", [g3]), null);
  await as(adminCtx, async () => {
    expectEq("会社の管理者に見えるのは自社の生成だけ", await count("select 1 from ai_generations"), 2);
    expectEq("直接追記 → 拒否",
      await rejects("insert into ai_generations (partner_id, tenant_id, user_id, keyword, model) values ($1, $2, $3, 'x', 'm')", [partner, tenantA, users.adminA]), true);
    expectEq("直接書き換え → 0行または拒否",
      await rejects("update ai_generations set status = 'running' where id = $1", [g1]) || (await affected("update ai_generations set status = 'running' where id = $1", [g1])) === 0, true);
  });
  await as({ userId: users.adminB, partnerId: partner, tenantId: tenantB }, async () => {
    expectEq("他社の管理者には0件", await count("select 1 from ai_generations"), 0);
  });
  await as({ userId: users.oem, partnerId: partner }, async () => {
    expectEq("OEM に見えるのは OEM 自身の生成だけ（会社の生成は見えない）", await count("select 1 from ai_generations"), 1);
  });
  expectEq("所有者でも削除できない（トリガー）", await (async () => {
    await db.exec("begin");
    const r = await rejects("delete from ai_generations where id = $1", [g1]);
    await db.exec("rollback");
    return r;
  })(), true);

  // ---------------------------------------------------------------------------
  console.log("■ AI の使用量の種類・教材の承認と版の保護（T14）");
  const policyA = await one("select id v from policies where tenant_id = $1 limit 1", [tenantA]);
  const policyB = await one("select id v from policies where tenant_id = $1 limit 1", [tenantB]);
  const usedBefore = Number(await one("select app.ai_generations_this_month($1, $2) v", [partner, tenantA]));
  const recUsage = (ctx: Ctx, kind: string, policy: string) =>
    as(ctx, () => rejects("select app.record_ai_usage($1, $2, '規定', 'model-z', 'succeeded', 1000, 500, 2000, null)", [kind, policy]));
  await asCommit(adminCtx, () => db.query("select app.record_ai_usage('policy_extract', $1, '規定', 'model-z', 'succeeded', 1000, 500, 2000, null)", [policyA]));
  await asCommit(adminCtx, () => db.query("select app.record_ai_usage('policy_transcribe', $1, '規定', 'model-h', 'succeeded', 1000, 900, 2000, null)", [policyA]));
  expectEq("規定の抽出・書き起こしを種類つきで記録できる",
    (await db.query("select kind, input_tokens, output_tokens from ai_generations where policy_id = $1 order by kind", [policyA])).rows,
    [{ kind: "policy_extract", input_tokens: 1000, output_tokens: 500 }, { kind: "policy_transcribe", input_tokens: 1000, output_tokens: 900 }]);
  expectEq("規定の抽出は教材生成の月の回数に数えない", Number(await one("select app.ai_generations_this_month($1, $2) v", [partner, tenantA])), usedBefore);
  expectEq("他社の規定の使用量は記録できない", await recUsage(adminCtx, "policy_extract", policyB), true);
  expectEq("閲覧のみの権限では記録できない", await recUsage({ userId: users.viewerA, partnerId: partner, tenantId: tenantA }, "policy_extract", policyA), true);
  expectEq("教材生成（deck）の種類では記録できない", await recUsage(adminCtx, "deck", policyA), true);

  // 標準教材の作成（運営）：会社なしの行。OEM の月の回数に数えない。付け替えは運営だけ・会社なしの教材生成だけ
  const oemCtx = { userId: users.oem, partnerId: partner };
  const ownerRejects = async (q: string, params: unknown[]) => {
    await db.exec("begin");
    const r = await rejects(q, params);
    await db.exec("rollback");
    return r;
  };
  const oemBefore = Number(await one("select app.ai_generations_this_month($1, null) v", [partner]));
  const std = await one("insert into ai_generations (partner_id, tenant_id, user_id, keyword, model, kind, status) values ($1, null, $2, '標準教材：確認', 'm', 'standard_deck', 'succeeded') returning id v", [partner, users.oem]);
  expectEq("標準教材の作成は OEM の月の回数に数えない", Number(await one("select app.ai_generations_this_month($1, null) v", [partner])), oemBefore);
  expectEq("標準教材の作成を会社つきで記録 → 拒否",
    await ownerRejects("insert into ai_generations (partner_id, tenant_id, user_id, keyword, model, kind) values ($1, $2, $3, 'x', 'm', 'standard_deck')", [partner, tenantA, users.adminA]), true);
  const oldDeck = await one("insert into ai_generations (partner_id, tenant_id, user_id, keyword, model, status) values ($1, null, $2, '標準教材：旧', 'm', 'succeeded') returning id v", [partner, users.oem]);
  expectEq("アプリの接続（OEM）は種類を付け替えられない", await as(oemCtx, async () =>
    (await rejects("update ai_generations set kind = 'standard_deck' where id = $1", [oldDeck])) || (await affected("update ai_generations set kind = 'standard_deck' where id = $1", [oldDeck])) === 0), true);
  expectEq("運営は会社なしの教材生成を標準教材の作成に付け替えられる", await affected("update ai_generations set kind = 'standard_deck' where id = $1", [oldDeck]), 1);
  expectEq("付け替えで回数が減る", Number(await one("select app.ai_generations_this_month($1, null) v", [partner])), oemBefore);
  expectEq("運営でも会社の教材生成は付け替えられない", await ownerRejects("update ai_generations set kind = 'standard_deck' where id = $1", [g1]), true);
  expectEq("運営でも付け替えと同時にほかの列は変えられない", await ownerRejects("update ai_generations set kind = 'deck', input_tokens = 1 where id = $1", [std]), true);

  // 自社の教材を作り、下書き → 承認 → 保護
  const course = await asCommit(adminCtx, async () =>
    (await db.query<{ id: string }>("insert into courses (scope, partner_id, tenant_id, slug, title) values ('tenant', $1, $2, 't14-check', '確認') returning id", [partner, tenantA])).rows[0].id);
  const v1 = await asCommit(adminCtx, async () => {
    const v = (await db.query<{ id: string }>("insert into course_versions (course_id, version_no, generated_by) values ($1, 1, 'ai') returning id", [course])).rows[0].id;
    await db.query("insert into slides (course_version_id, position, title) values ($1, 1, '1枚目')", [v]);
    await db.query("insert into quizzes (course_version_id, position, question, options, answer_index) values ($1, 1, '問', '{a,b}', 0)", [v]);
    return v;
  });
  expectEq("生成結果から作った版を生成履歴に書き込む（1回目）", await asCommit(adminCtx, async () => (await db.query<{ ok: boolean }>("select app.link_ai_generation($1, $2) ok", [g1, v1])).rows[0].ok), true);
  expectEq("2回目は書き込まれない", await asCommit(adminCtx, async () => (await db.query<{ ok: boolean }>("select app.link_ai_generation($1, $2) ok", [g1, v1])).rows[0].ok), false);
  await as({ userId: users.adminB, partnerId: partner, tenantId: tenantB }, async () => {
    expectEq("下書きの版は他社から見えない", await count("select 1 from course_versions where id = $1", [v1]), 0);
  });
  await asCommit(adminCtx, async () => {
    await db.query("update course_versions set status = 'approved', approved_at = now(), approved_by = $2, content_sha256 = repeat('a', 64) where id = $1", [v1, users.adminA]);
    await db.query("update courses set current_version_id = $1 where id = $2", [v1, course]);
  });
  await as(adminCtx, async () => {
    expectEq("承認した版のスライドを書き換える → 拒否", await rejects("update slides set title = 'x' where course_version_id = $1", [v1]), true);
    expectEq("承認した版にスライドを足す → 拒否", await rejects("insert into slides (course_version_id, position, title) values ($1, 2, 'x')", [v1]), true);
    expectEq("承認した版のクイズを消す → 拒否", await rejects("delete from quizzes where course_version_id = $1", [v1]), true);
    expectEq("承認した版を下書きに戻す → 拒否", await rejects("update course_versions set status = 'draft' where id = $1", [v1]), true);
    expectEq("承認した版を削除 → 拒否", await rejects("delete from course_versions where id = $1", [v1]), true);
    expectEq("会社の管理者が「監修済み」にする → 拒否", await rejects("update course_versions set supervision = 'supervised' where id = $1", [v1]), true);
    expectEq("承認した版を廃止にする → 1行", await affected("update course_versions set status = 'retired' where id = $1", [v1]), 1);
  });
  // 標準教材の AI 下書き（運営が登録）は配信できない
  const stdDraft = await one(`with c as (insert into courses (scope, slug, title) values ('standard', 't14-std', '標準の下書き') returning id)
                              insert into course_versions (course_id, version_no, generated_by) select id, 1, 'ai' from c returning id v`);
  await as(adminCtx, async () => {
    expectEq("AI下書きの標準教材を配信する → 拒否",
      await rejects("insert into deliveries (partner_id, tenant_id, course_version_id, title, due_on) values ($1, $2, $3, 'x', current_date + 7)", [partner, tenantA, stdDraft]), true);
    expectEq("標準教材の下書きを会社の管理者が承認する → 0行または拒否",
      await rejects("update course_versions set status = 'approved', approved_at = now() where id = $1", [stdDraft]) ||
        (await affected("update course_versions set status = 'approved', approved_at = now() where id = $1", [stdDraft])) === 0, true);
  });
  expectEq("運営（所有者）は標準教材を確認済みにできる",
    await affected("update course_versions set status = 'approved', approved_at = now() where id = $1", [stdDraft]), 1);

  // ---------------------------------------------------------------------------
  console.log("■ 証跡の発行記録の保護と検証（T15）");
  const tokenA = "a".repeat(64);
  const evA = await asCommit(adminCtx, async () =>
    (await db.query<{ id: string }>(
      `insert into evidence_reports (partner_id, tenant_id, report_no, title, snapshot, snapshot_sha256, verify_token)
       values ($1, $2, 'EV-TEST-1', '証跡', '{"period_label":"期間","summary":{"targets":3,"completed":2}}', $3, $4) returning id`,
      [partner, tenantA, "0".repeat(64), tokenA])).rows[0].id);
  type VerifyRow = { report_no: string; pdf_sha256: string; target_count: number; completed_count: number; period_label: string };
  const verify = (token: string) => as({}, async () => (await db.query<VerifyRow>("select * from app.verify_evidence($1)", [token])).rows);
  expectEq("PDF のハッシュ値を書く前は検証ページに出ない", (await verify(tokenA)).length, 0);
  expectEq("会社の管理者が PDF のハッシュ値を書き込む（1回目）",
    await asCommit(adminCtx, () => affected("update evidence_reports set pdf_sha256 = $2 where id = $1", [evA, "b".repeat(64)])), 1);
  await as(adminCtx, async () => {
    expectEq("ハッシュ値の書き換え（2回目）→ 拒否", await rejects("update evidence_reports set pdf_sha256 = $2 where id = $1", [evA, "c".repeat(64)]), true);
    expectEq("スナップショットの書き換え → 拒否", await rejects("update evidence_reports set snapshot = '{}' where id = $1", [evA]), true);
    expectEq("発行記録の削除 → 拒否", await rejects("delete from evidence_reports where id = $1", [evA]), true);
  });
  await as({ userId: users.adminB, partnerId: partner, tenantId: tenantB }, async () => {
    expectEq("他社の管理者には見えない", await count("select 1 from evidence_reports where id = $1", [evA]), 0);
  });
  expectEq("所有者でも削除できない", await (async () => {
    await db.exec("begin");
    const r = await rejects("delete from evidence_reports where id = $1", [evA]);
    await db.exec("rollback");
    return r;
  })(), true);
  expectEq("検証（ログインなし）：文書番号・人数・ハッシュ値だけを返す",
    (await verify(tokenA)).map((r) => ({ report_no: r.report_no, pdf_sha256: r.pdf_sha256, target_count: r.target_count, completed_count: r.completed_count, period_label: r.period_label })),
    [{ report_no: "EV-TEST-1", pdf_sha256: "b".repeat(64), target_count: 3, completed_count: 2, period_label: "期間" }]);
  expectEq("検証：違う文字列 → 0件", (await verify("d".repeat(64))).length, 0);
  expectEq("検証：形式が違う文字列 → 0件", (await verify("' or true --")).length, 0);

  console.log("■ カテゴリ別の集計（弱点分析・T16）");
  {
    // A社の5人・B社の4人に、初回の回答（カテゴリ physical）を足す。正解は A社で2人、B社で1人
    const pick = async (tenant: string, n: number) =>
      (
        await db.query<{ id: string }>(
          `select distinct on (e.member_id) e.id from enrollments e where e.tenant_id = $1 order by e.member_id, e.id limit $2`,
          [tenant, n],
        )
      ).rows.map((r) => r.id);
    const add = async (tenant: string, ids: string[], correctCount: number) => {
      for (const [i, id] of ids.entries()) {
        await db.query(
          `insert into learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
           values ($1, $2, $3, 'quiz_answer', $4::jsonb)`,
          [
            partner,
            tenant,
            id,
            JSON.stringify({
              question: 99,
              answer: 0,
              correct: i < correctCount,
              category: "physical",
              attempt: 1,
            }),
          ],
        );
        // 再受験の回答は数えない
        await db.query(
          `insert into learning_events (partner_id, tenant_id, enrollment_id, event_type, payload)
           values ($1, $2, $3, 'quiz_answer', $4::jsonb)`,
          [
            partner,
            tenant,
            id,
            JSON.stringify({
              question: 99,
              answer: 0,
              correct: true,
              category: "physical",
              attempt: 2,
            }),
          ],
        );
      }
    };
    await add(tenantA, await pick(tenantA, 5), 2);
    await add(tenantB, await pick(tenantB, 4), 1);
    const rows = await as(
      { userId: users.oem, partnerId: partner },
      async () =>
        (
          await db.query<{
            tenant_id: string;
            category: string;
            answered: number;
            incorrect: number;
            learners: number;
          }>("select * from app.partner_category_summary()")
        ).rows,
    );
    const a = rows.find(
      (r) => r.tenant_id === tenantA && r.category === "physical",
    );
    expectEq(
      "OEM：A社の physical は初回の回答だけ数える（5人・不正解3）",
      a ? [a.learners, a.incorrect] : null,
      [5, 3],
    );
    expectEq(
      "OEM：回答した人が5人未満の会社×カテゴリは返さない（B社の physical）",
      rows.some((r) => r.tenant_id === tenantB && r.category === "physical"),
      false,
    );
    expectEq(
      "OEM：どの行も5人以上",
      rows.every((r) => r.learners >= 5),
      true,
    );
    expectEq(
      "会社の管理者は集計関数で0件（OEM 用）",
      await as(adminCtx, () =>
        count("select * from app.partner_category_summary()"),
      ),
      0,
    );
    expectEq(
      "所属のないユーザーは集計関数で0件",
      await as({ userId: users.stranger, partnerId: partner }, () =>
        count("select * from app.partner_category_summary()"),
      ),
      0,
    );
  }

  console.log("■ 監査ログ（T23）");
  {
    // アプリ（lib/dal/audit.ts）と同じ書き方：会社の操作は会社に、OEM の操作はパートナーに結びつける
    const write = (ctx: Ctx, action: string) =>
      db.query(
        `insert into audit_events (actor_user_id, actor_label, partner_id, tenant_id, action, metadata, ip)
         select $1::uuid, 'test', s.partner_id, s.tenant_id, $2, '{}'::jsonb, '203.0.113.1'::inet
           from (${ctx.tenantId ? "select t.partner_id, t.id from tenants t where t.id = app.active_tenant_id()" : "select app.active_partner_id(), null::uuid"}) as s(partner_id, tenant_id)`,
        [ctx.userId, action],
      );
    const oemCtx = { userId: users.oem, partnerId: partner };
    await asCommit(adminCtx, () => write(adminCtx, "t23.tenant_a"));
    await asCommit({ userId: users.adminB, partnerId: partner, tenantId: tenantB }, () =>
      write({ userId: users.adminB, partnerId: partner, tenantId: tenantB }, "t23.tenant_b"));
    await asCommit(oemCtx, () => write(oemCtx, "t23.oem"));
    const seen = (ctx: Ctx) =>
      as(ctx, async () => (await db.query<{ action: string }>("select action from audit_events where action like 't23.%' order by action")).rows.map((r) => r.action));
    expectEq("自社の管理者：自社の記録だけ見える", await seen(adminCtx), ["t23.tenant_a"]);
    expectEq("閲覧のみの管理者：見えない", await seen({ userId: users.viewerA, partnerId: partner, tenantId: tenantA }), []);
    expectEq("OEM：自分の操作だけ見える（会社の記録は見えない）", await seen(oemCtx), ["t23.oem"]);
    await as(adminCtx, async () => {
      expectEq("他人として書く → 拒否", await rejects(
        "insert into audit_events (actor_user_id, partner_id, tenant_id, action) values ($1, $2, $3, 'x')", [users.adminB, partner, tenantA]), true);
      expectEq("他社の記録として書く → 拒否", await rejects(
        "insert into audit_events (actor_user_id, partner_id, tenant_id, action) values ($1, $2, $3, 'x')", [users.adminA, partner, tenantB]), true);
      expectEq("書き換え → 拒否", await rejects("update audit_events set action = 'x' where action = 't23.tenant_a'"), true);
      expectEq("削除 → 拒否", await rejects("delete from audit_events where action = 't23.tenant_a'"), true);
    });
    expectEq("所有者でも書き換えできない", await (async () => {
      await db.exec("begin");
      const r = await rejects("update audit_events set action = 'x' where action = 't23.tenant_a'");
      await db.exec("rollback");
      return r;
    })(), true);
  }

  console.log("■ 契約プラン（0015）：機能のオン・オフと月の上限");
  {
    const adminB = { userId: users.adminB, partnerId: partner, tenantId: tenantB };
    expectEq("今ある企業はすべてモニター", await one("select string_agg(distinct plan_code, ',') v from tenants where slug in ('smart-flow', 'chiyoda', 'a-corp')"), "monitor");
    expectEq("モニターはすべての機能が使える（教材の生成は月100回）",
      (await db.query("select feature, enabled, monthly_limit from plan_features where plan_code = 'monitor' order by feature")).rows,
      [
        { feature: "deck_customize", enabled: true, monthly_limit: null },
        { feature: "deck_generate", enabled: true, monthly_limit: 100 },
        { feature: "policy_extract", enabled: true, monthly_limit: 10 },
        { feature: "video_generate", enabled: true, monthly_limit: null },
        { feature: "video_lesson", enabled: true, monthly_limit: null },
      ]);
    expectEq("ないプランは割り当てられない", await ownerRejects("update tenants set plan_code = 'no-such-plan' where id = $1", [tenantB]), true);
    expectEq("回数を数えない機能に上限 → 拒否",
      await ownerRejects("update plan_features set monthly_limit = 5 where plan_code = 'monitor' and feature = 'video_lesson'", []), true);
    await as(adminB, async () => {
      expectEq("会社の管理者はプランを読める", Number(await one("select count(*)::int v from plan_features where plan_code = 'monitor'")), 5);
      expectEq("会社の管理者はプランを書き換えられない",
        await rejects("update plan_features set monthly_limit = 999 where plan_code = 'monitor'"), true);
      expectEq("会社の管理者はプランを足せない", await rejects("insert into plans (code, name) values ('x-plan', 'x')"), true);
      const usedNow = Number(await one("select app.ai_generations_this_month($1, $2) v", [partner, tenantB]));
      expectEq("自社のプランと今月の使用", (await db.query("select plan_code, feature, used from app.my_plan_usage() where feature in ('deck_generate', 'video_lesson') order by feature")).rows,
        [{ plan_code: "monitor", feature: "deck_generate", used: usedNow },
         { plan_code: "monitor", feature: "video_lesson", used: null }]);
    });
    expectEq("文脈なし（ログインなし）ではプランは見えない", await as({}, () => count("select 1 from plans")), 0);
    expectEq("OEM には自社のプランの使用は出ない（会社として使っていない）", await as({ userId: users.oem, partnerId: partner }, () => count("select * from app.my_plan_usage()")), 0);

    // 確認用のプラン：教材の生成だけ（月1回）。B社に割り当てて、使えない機能が断られることを確かめる
    await db.query("insert into plans (code, name) values ('limited-test', '確認用（生成だけ）')");
    await db.query(`insert into plan_features (plan_code, feature, enabled, monthly_limit) values
      ('limited-test', 'deck_generate', true, 1), ('limited-test', 'deck_customize', false, null),
      ('limited-test', 'policy_extract', false, null)`); // video_lesson は行なし（プランにない機能は使えない）
    await db.query("update tenants set plan_code = 'limited-test' where id = $1", [tenantB]);
    const genMsg = async (feature: string, limit = 100) => as(adminB, async () => {
      try {
        await db.query("select app.start_ai_generation('テスト', 'model-x', $2, 100, 10, $1)", [feature, limit]);
        return "ok";
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    });
    expectEq("使えない機能（差し込み）→ プラン名つきで拒否", await genMsg("deck_customize"), "ご契約のプラン（確認用（生成だけ））では、この機能は使えません");
    expectEq("知らない機能の名前 → 拒否", await genMsg("video_generate"), "機能の種類が正しくありません");
    const usedB = Number(await one("select app.ai_generations_this_month($1, $2) v", [partner, tenantB]));
    expectEq(`使える機能でも、プランの月の上限（1回）に達していれば拒否（B社は今月 ${usedB} 回）`,
      await genMsg("deck_generate"), usedB >= 1 ? "今月の生成回数の上限（1 回）に達しました。来月まで生成できません" : "ok");
    await db.query("update plan_features set monthly_limit = null where plan_code = 'limited-test' and feature = 'deck_generate'");
    expectEq("上限なし（null）なら、アプリが 0 を渡しても始められる", await genMsg("deck_generate", 0), "ok");
    expectEq("これまでの呼び方（機能の指定なし）は教材の生成として扱う", await as(adminB, async () =>
      (await db.query("select app.start_ai_generation('テスト', 'model-x', 0, 100, 10) v")).rows.length), 1);
    await as(adminB, async () => {
      expectEq("社内規定の読み取りが使えないプラン → 規定の登録を拒否", await rejects(
        `insert into policies (partner_id, tenant_id, title, file_name, status, uploaded_by) values ($1, $2, '確認', 'x.pdf', 'extracting', $3)`,
        [partner, tenantB, users.adminB]), true);
    });
    const bDelivery = await one("select id v from deliveries where tenant_id = $1 limit 1", [tenantB]);
    expectEq("動画での受講がないプラン → 動画の配信にできない",
      await ownerRejects("update deliveries set learning_mode = 'video' where id = $1", [bDelivery]), true);
    expectEq("OEM の生成はプランではなく、渡した上限（0）で断る", await as({ userId: users.oem, partnerId: partner }, () =>
      rejects("select app.start_ai_generation('テスト', 'model-x', 0, 100, 10, 'deck_generate')")), true);
    // 規定の月の件数：モニター（月10件）の上限を「今月の件数 + 1」にして、2件目を断る
    await db.query("update tenants set plan_code = 'monitor' where id = $1", [tenantB]);
    const policiesThisMonth = Number(await one(`select count(*)::int v from policies where tenant_id = $1
      and uploaded_at >= (date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo')`, [tenantB]));
    await db.query("update plan_features set monthly_limit = $1 where plan_code = 'monitor' and feature = 'policy_extract'", [policiesThisMonth + 1]);
    await as(adminB, async () => {
      await db.query(`insert into policies (partner_id, tenant_id, title, file_name, status, uploaded_by) values ($1, $2, '確認', 'x.pdf', 'extracting', $3)`,
        [partner, tenantB, users.adminB]);
      expectEq("規定の登録はプランの月の件数まで（超えたら拒否）", await rejects(
        `insert into policies (partner_id, tenant_id, title, file_name, status, uploaded_by) values ($1, $2, '確認2', 'y.pdf', 'extracting', $3)`,
        [partner, tenantB, users.adminB]), true);
    });
    await db.query("update plan_features set monthly_limit = 10 where plan_code = 'monitor' and feature = 'policy_extract'");
  }

  // ---------------------------------------------------------------------------
  console.log("■ 動画教材（V07・V08）：動画の記録・受講形式・視聴の記録");
  {
    // A社・B社の受講中の配信（まだ始めていない受講者がいるもの）に、会社ごとの動画を付ける（運営＝所有者として）
    const pick = async (tenant: string) =>
      (await db.query<{ delivery_id: string; version_id: string; member_id: string; enrollment_id: string; keys: number[] }>(`
        select d.id as delivery_id, d.course_version_id as version_id, e.member_id, e.id as enrollment_id,
               (select array_agg(q.answer_index::int order by q.position) from quizzes q where q.course_version_id = d.course_version_id) as keys
          from deliveries d join enrollments e on e.delivery_id = d.id
         where d.tenant_id = $1 and d.status = 'active' and e.status = 'not_started'
           and exists (select 1 from quizzes q where q.course_version_id = d.course_version_id)
         order by d.id, e.id limit 1`, [tenant])).rows[0];
    const va = await pick(tenantA);
    const vb = await pick(tenantB);
    const chapters = JSON.stringify([
      { index: 0, title: "はじめに", start: 0, end: 50 },
      { index: 1, title: "まとめ", start: 50, end: 100 },
    ]);
    const insertVideo = (versionId: string, tenant: string, partnerId: string) =>
      db.query<{ v: string }>(
        `insert into course_videos (course_version_id, partner_id, tenant_id, lesson_id, storage_path, sha256,
                                    size_bytes, duration_sec, chapters, voice_credit)
         values ($1::uuid, $2::uuid, $3::uuid, 'test-lesson', 'videos/test/' || $3::text || '/' || $1::text || '.mp4', repeat('a', 64), 1000, 100, $4::jsonb,
                 'VOICEVOX:No.7') returning id v`,
        [versionId, partnerId, tenant, chapters]);

    expectEq("動画のない教材を動画の配信にする → 拒否",
      await ownerRejects("update deliveries set learning_mode = 'video' where id = $1", [va.delivery_id]), true);
    const videoA = (await insertVideo(va.version_id, tenantA, partner)).rows[0].v;
    const videoB = (await insertVideo(vb.version_id, tenantB, partner)).rows[0].v;
    expectEq("同じ版・同じ会社に2本目 → 拒否", await ownerRejects(
      `insert into course_videos (course_version_id, partner_id, tenant_id, lesson_id, storage_path, sha256, size_bytes, duration_sec, chapters)
       values ($1, $2, $3, 'x', 'videos/x.mp4', repeat('b', 64), 1, 100, $4::jsonb)`, [va.version_id, partner, tenantA, chapters]), true);
    const draftVersion = await one("select id v from course_versions where status = 'draft' limit 1");
    if (draftVersion) {
      expectEq("下書きの版に動画を付ける → 拒否", await ownerRejects(
        `insert into course_videos (course_version_id, partner_id, tenant_id, lesson_id, storage_path, sha256, size_bytes, duration_sec, chapters)
         values ($1, null, null, 'x', 'videos/x.mp4', repeat('b', 64), 1, 100, $2::jsonb)`, [draftVersion, chapters]), true);
    }
    expectEq("チャプターが動画の長さを超える → 拒否", await ownerRejects(
      `update course_videos set chapters = '[{"index":0,"title":"x","start":0,"end":500}]'::jsonb where id = $1`, [videoA]), true);
    await db.query("update deliveries set learning_mode = 'video' where id = $1", [va.delivery_id]);

    const adminA = { userId: users.adminA, partnerId: partner, tenantId: tenantA };
    const adminB = { userId: users.adminB, partnerId: partner, tenantId: tenantB };
    const seenVideos = (ctx: Ctx) =>
      as(ctx, async () => (await db.query<{ id: string }>("select id from course_videos where lesson_id = 'test-lesson' order by id")).rows.map((r) => r.id));
    expectEq("A社の管理者：A社の動画だけ見える", await seenVideos(adminA), [videoA]);
    expectEq("B社の管理者：A社の動画は見えない", await seenVideos(adminB), [videoB]);
    expectEq("A社の受講者：A社の動画だけ見える", await seenVideos({ memberId: va.member_id, tenantId: tenantA }), [videoA]);
    expectEq("B社の受講者：A社の動画は見えない", await seenVideos({ memberId: vb.member_id, tenantId: tenantB }), [videoB]);
    expectEq("OEM：担当する会社の動画が見える", (await seenVideos({ userId: users.oem, partnerId: partner })).length, 2);
    expectEq("文脈なし：見えない", await seenVideos({}), []);
    await as(adminA, async () => {
      expectEq("アプリから動画の記録を書く → 拒否", await rejects(
        `insert into course_videos (course_version_id, partner_id, tenant_id, lesson_id, storage_path, sha256, size_bytes, duration_sec, chapters)
         values ($1, $2, $3, 'x', 'videos/x.mp4', repeat('c', 64), 1, 100, $4::jsonb)`, [vb.version_id, partner, tenantA, chapters]), true);
      expectEq("アプリから動画の記録を書き換える → 拒否",
        await rejects("update course_videos set sha256 = repeat('d', 64) where id = $1", [videoA]), true);
      expectEq("B社の配信の受講形式を A社の管理者が変える → 0件",
        await affected("update deliveries set learning_mode = 'slides' where id = $1", [vb.delivery_id]), 0);
    });

    // 受講者：視聴の記録（関数だけ）。now() はトランザクションの開始時刻なので、経過時間は所有者が時刻をずらして作る
    const learner = { memberId: va.member_id, tenantId: tenantA };
    const rec = (type: string, pos: number, ranges: unknown = null, reason: string | null = null) =>
      db.query<{ completed: boolean; accepted: boolean; ranges: number[][]; chapters_done: number[] }>(
        "select * from app.learner_record_video($1, $2, $3, $4::jsonb, $5, $6, $7)",
        [va.delivery_id, type, pos, ranges === null ? null : JSON.stringify(ranges), 0, reason, null]);
    const back = (sec: number) =>
      db.query(`update enrollments set video_checked_at = video_checked_at - make_interval(secs => $2::double precision) where id = $1`, [va.enrollment_id, sec]);
    const play = await asCommit(learner, async () => (await rec("video_play", 0)).rows[0]);
    expectEq("再生を始める → 受講開始・まだ最後まで見ていない",
      [play.completed, await one("select status v from enrollments where id = $1", [va.enrollment_id])], [false, "in_progress"]);
    await as(learner, async () => {
      expectEq("最後まで見る前のテスト → 拒否",
        await rejects("select app.learner_submit_quiz($1, $2::int[])", [va.delivery_id, va.keys]), true);
      expectEq("動画の長さを超える範囲 → 拒否", await rejects(
        "select app.learner_record_video($1, 'video_progress', 10, $2::jsonb, 10, 'interval', null)", [va.delivery_id, "[[0, 500]]"]), true);
      expectEq("形の崩れた範囲 → 拒否", await rejects(
        "select app.learner_record_video($1, 'video_progress', 10, $2::jsonb, 10, 'interval', null)", [va.delivery_id, '[["a", 1]]']), true);
      expectEq("知らない種類の記録 → 拒否", await rejects(
        "select app.learner_record_video($1, 'video_seek', 10, null, 0, null, null)", [va.delivery_id]), true);
    });
    const jump = await asCommit(learner, async () => (await rec("video_progress", 100, [[0, 100]], "ended")).rows[0]);
    expectEq("再生してすぐ全部見たと送る（早送り・書き換え）→ 受け付けない", [jump.accepted, jump.completed, jump.ranges], [false, false, []]);
    await back(40);
    const half = await asCommit(learner, async () => (await rec("video_progress", 40, [[0, 40]], "interval")).rows[0]);
    expectEq("40秒たって40秒分 → 受け付ける", [half.accepted, half.completed, half.ranges, half.chapters_done], [true, false, [[0, 40]], []]);
    await back(70);
    const done = await asCommit(learner, async () => (await rec("video_progress", 100, [[0, 100]], "ended")).rows[0]);
    expectEq("さらに70秒たって残りを見る → 全チャプター視聴済み", [done.accepted, done.completed, done.chapters_done], [true, true, [0, 1]]);
    expectEq("視聴ログに動画のハッシュと範囲が残る",
      (await db.query("select payload->>'video_sha256' sha, payload->'ranges' ranges from learning_events where enrollment_id = $1 and event_type = 'video_progress' order by id desc limit 1", [va.enrollment_id])).rows[0],
      { sha: "a".repeat(64), ranges: [[0, 100]] });
    await as(learner, async () => {
      const r = (await db.query<{ passed: boolean }>("select * from app.learner_submit_quiz($1, $2::int[])", [va.delivery_id, va.keys])).rows[0];
      expectEq("最後まで見た後のテスト → 受け付ける", r.passed, true);
    });
    await as({ memberId: vb.member_id, tenantId: tenantB }, async () => {
      expectEq("B社の受講者が A社の配信に記録する → 拒否",
        await rejects("select app.learner_record_video($1, 'video_play', 0, null, 0, null, null)", [va.delivery_id]), true);
      expectEq("スライド形式の配信に動画の記録 → 拒否",
        await rejects("select app.learner_record_video($1, 'video_play', 0, null, 0, null, null)", [vb.delivery_id]), true);
    });
    // 動画が消された動画の配信：受講画面はスライドを出すので、テストの条件もスライドの閲覧に戻る
    await db.query("update deliveries set learning_mode = 'video' where id = $1", [vb.delivery_id]);
    await db.query("delete from course_videos where id = $1", [videoB]);
    await as({ memberId: vb.member_id, tenantId: tenantB }, async () => {
      expectEq("動画が消された配信に動画の記録 → 拒否",
        await rejects("select app.learner_record_video($1, 'video_play', 0, null, 0, null, null)", [vb.delivery_id]), true);
      let message = "";
      try {
        await db.exec("savepoint s");
        await db.query("select app.learner_submit_quiz($1, $2::int[])", [vb.delivery_id, vb.keys]);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      } finally {
        await db.exec("rollback to savepoint s");
      }
      expectEq("動画が消された配信のテストは、スライドの閲覧で確かめる", message, "すべてのスライドを見てからテストを受けてください");
    });
    // ---- 視聴の記録の詳しい内容（0016）：開いた回数・早送りしようとした回数・実際に再生した時間・管理する側の表示
    const rec9 = (who: Ctx, type: string, pos: number, extra: { played?: number; requested?: number; watched?: number } = {}) =>
      asCommit(who, async () => (await db.query(
        "select * from app.learner_record_video($1, $2, $3, null, $4, null, null, $5, $6)",
        [va.delivery_id, type, pos, extra.watched ?? 0, extra.played ?? null, extra.requested ?? null])).rows[0]);
    const evCount = (type: string, enrollment = va.enrollment_id) =>
      count("select 1 from learning_events where enrollment_id = $1 and event_type = $2", [enrollment, type]);
    // 同じ配信のまだ始めていない別の受講者：開いただけでは受講を始めたことにしない
    const other = (await db.query<{ member_id: string; enrollment_id: string }>(
      "select member_id, id as enrollment_id from enrollments where delivery_id = $1 and status = 'not_started' and member_id <> $2 limit 1",
      [va.delivery_id, va.member_id])).rows[0];
    if (other) {
      await rec9({ memberId: other.member_id, tenantId: tenantA }, "video_open", 0);
      expectEq("開いただけ → 記録は残るが、受講は始めていない",
        [await evCount("video_open", other.enrollment_id), await one("select status v from enrollments where id = $1", [other.enrollment_id])], [1, "not_started"]);
      await rec9({ memberId: other.member_id, tenantId: tenantA }, "video_pause", 0, { played: 500 });
      expectEq("再生の記録がないのに再生した時間を送る → 0秒として記録",
        Number(await one("select (payload->>'played')::numeric v from learning_events where enrollment_id = $1 and event_type = 'video_pause'", [other.enrollment_id])), 0);
    }
    await rec9(learner, "video_open", 0);
    await rec9(learner, "video_open", 0);
    expectEq("開いた回数を数える", await evCount("video_open"), 2);
    await rec9(learner, "video_seek_blocked", 10, { requested: 90 });
    await rec9(learner, "video_seek_blocked", 10, { requested: 95 });
    expectEq("早送りしようとした記録（1秒以内に続いた分は1回にまとめる）", await evCount("video_seek_blocked"), 1);
    await as(learner, async () => {
      expectEq("早送りの位置が動画の長さを超える → 拒否", await rejects(
        "select app.learner_record_video($1, 'video_seek_blocked', 10, null, 0, null, null, null, 500)", [va.delivery_id]), true);
      expectEq("再生した時間がマイナス → 拒否", await rejects(
        "select app.learner_record_video($1, 'video_pause', 10, null, 0, null, null, -1, null)", [va.delivery_id]), true);
    });
    await rec9(learner, "video_play", 20);
    await rec9(learner, "video_pause", 25, { played: 9999, watched: 100 });
    const playedLast = Number(await one(
      "select (payload->>'played')::numeric v from learning_events where enrollment_id = $1 and event_type = 'video_pause' order by id desc limit 1", [va.enrollment_id]));
    expectEq(`実際に再生した時間は、前回の記録からの経過時間 × 1.1 + 3 秒まで（9999 → ${playedLast}）`, playedLast > 0 && playedLast <= 10, true);

    const watchRows = (ctx: Ctx) => as(ctx, async () => (await db.query<Record<string, unknown>>(
      "select * from app.video_watch_by_delivery($1)", [va.delivery_id])).rows);
    const mine = (await watchRows(adminA)).find((r) => r.member_id === va.member_id)!;
    expectEq("A社の管理者：受講者ごとの視聴の記録", {
      watched_pct: mine.watched_pct, chapters: `${mine.chapters_done}/${mine.chapters_total}`, played: Number(mine.played_sec),
      last_position: Number(mine.last_position), opens: mine.open_count, seeks: mine.seek_blocked_count,
      first_before_last: new Date(String(mine.first_watched_at)) <= new Date(String(mine.last_watched_at)), completed: mine.video_completed_at !== null,
    }, { watched_pct: 100, chapters: "2/2", played: playedLast, last_position: 25, opens: 2, seeks: 1, first_before_last: true, completed: true });
    expectEq("A社の管理者：配信の対象者全員の行が出る（まだ見ていない人も）",
      (await watchRows(adminA)).length, Number(await one("select count(*)::int v from enrollments where delivery_id = $1", [va.delivery_id])));
    expectEq("B社の管理者：A社の配信の視聴の記録は0行", (await watchRows(adminB)).length, 0);
    expectEq("OEM：受講者ごとの視聴の記録は0行", (await watchRows({ userId: users.oem, partnerId: partner })).length, 0);
    expectEq("文脈なし：0行", (await watchRows({})).length, 0);
    expectEq("視聴の記録は追記のみ（書き換え → 拒否）",
      await ownerRejects("update learning_events set payload = '{}'::jsonb where enrollment_id = $1 and event_type = 'video_open'", [va.enrollment_id]), true);

    const byTenant = (ctx: Ctx) => as(ctx, async () => (await db.query<Record<string, unknown>>("select * from app.video_watch_by_tenant()")).rows);
    const oemRows = await byTenant({ userId: users.oem, partnerId: partner });
    const aRow = oemRows.find((r) => r.tenant_id === tenantA)!;
    expectEq("OEM：企業ごとの集計（視聴した人が5人未満なので平均は出さない）", {
      video_deliveries: aRow.video_deliveries, viewers: aRow.viewers, completed: aRow.completed,
      avg: aRow.avg_watched_pct, total: aRow.total_played_sec,
    }, { video_deliveries: 1, viewers: other ? 2 : 1, completed: 1, avg: null, total: null });
    expectEq("OEM：集計に受講者個人の列はない", Object.keys(aRow).some((k) => k.startsWith("member")), false);
    expectEq("OEM：担当する企業がすべて出る（動画の配信がない企業も0で）", oemRows.length,
      Number(await one("select count(*)::int v from tenants where partner_id = $1 and status <> 'deleted'", [partner])));
    expectEq("会社の管理者：企業ごとの集計は0行", (await byTenant(adminA)).length, 0);
    expectEq("受講者：企業ごとの集計は0行", (await byTenant(learner)).length, 0);

    await as(adminA, async () => {
      expectEq("管理者は受講者の動画の関数を使えない",
        await rejects("select app.learner_record_video($1, 'video_play', 0, null, 0, null, null)", [va.delivery_id]), true);
    });
  }

  await db.close();
  console.log(failures === 0 ? "\nすべて成功" : `\n失敗 ${failures} 件`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
