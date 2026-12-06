/**
 * 操作マニュアル動画の録画用のサンプルデータ（manual/）。
 * 組み込みの Postgres（PGlite）にマイグレーションを当て、アプリの DAL（自動テストと同じ使い方）でデータを作り、
 * データの入った PGlite をファイル（tar）に書き出す。録画用の起動（lib/preload.mjs）が章ごとに、このファイルの写しから起動する。
 *
 *   npx tsx --conditions=react-server manual/lib/seed.ts <出力の tar> <秘密の JSON>（プロジェクトのルートで）
 *
 * - 会社名・人名・メールアドレスはすべてダミー（@example.test）。実在の会社・個人のデータは入れない
 * - パスワード・受講リンク・招待のリンクは実行のたびに乱数で作り、<秘密の JSON>（録画の後で消す）にだけ書く。画面・ログには出さない
 * - 標準教材は standard-review/（運営の確認用の JSON）から読む。教材のテレワークは「教材をつくる」の生成結果の見本に使うので入れない
 * - Claude API・メール・R2・動画の書き出しは使わない（メールは録画用の取り込み先へ。AI の生成は手で作った結果を入れる）
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { hashPassword } from "better-auth/crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import type { DalContext } from "@/lib/dal/context";
import type { LearnerContext } from "@/lib/learner/session";
import type { SlideDeck } from "@/lib/types";

const [, , outTar, secretsFile, mailLog] = process.argv;
if (!outTar || !secretsFile || !mailLog) throw new Error("使い方: seed.ts <出力の tar> <秘密の JSON> <メールの取り込み先>");
process.env.NEXT_PUBLIC_MANUAL_RECORDING = "1";
process.env.MANUAL_MAIL_LOG = mailLog;
process.env.APP_BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3210";
delete process.env.RESEND_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

const root = process.cwd();
const secret = () => randomBytes(18).toString("base64url");
const STANDARD = ["security-policy", "phishing", "password-mfa", "personal-info", "incident-report", "outsourcing", "sns"];
const daysFromNow = (d: number) => new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10);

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
  const must = <T extends { ok: boolean; error?: string }>(label: string, r: T): T => {
    if (!r.ok) throw new Error(`${label}: ${r.error ?? "失敗"}`);
    return r;
  };

  const { saveDraft, approveVersion, approveProvidedCourse, listCourses } = await import("@/lib/dal/courses");
  const { addMember, createGroup, importMembersCsv } = await import("@/lib/dal/member-writes");
  const { createDelivery } = await import("@/lib/dal/delivery-writes");
  const { issueLearnerLink } = await import("@/lib/dal/learner-links");
  const { recordSlideView, submitQuiz, getMyCourse } = await import("@/lib/dal/learner");
  const { inviteTenantAdmin } = await import("@/lib/dal/tenant-admin");
  const { createPolicy, saveExtraction, getPolicyReview, saveReview } = await import("@/lib/dal/policies");

  // ---------------------------------------------------------------- 会社・アカウント
  const partner = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('sample-oem', 'サンプル運営', '情報セキュリティ教育ツール', false) returning id v");
  const tenant = (slug: string, name: string, industry: string, employees: number, auditIn: number, auditType: string) =>
    one(
      `insert into tenants (partner_id, slug, display_name, industry, plan_code, status, employee_count, contract_started_on, contract_renewal_on, audit_due_on, audit_type)
       values ($1, $2, $3, $4, 'monitor', 'active', $5, current_date - 60, current_date + 305, current_date + $6::int, $7) returning id v`,
      [partner, slug, name, industry, employees, auditIn, auditType],
    );
  const tS = await tenant("sample", "サンプル株式会社", "製造業", 120, 75, "維持審査");
  const tA = await tenant("sample-shoji", "サンプル商事株式会社", "卸売業", 45, 40, "更新審査");
  const tB = await tenant("mihon-kogyo", "見本工業株式会社", "建設業", 80, 150, "維持審査");

  const passwords = { oem: secret(), admin: secret(), newAdmin: secret() };
  const user = async (name: string, email: string, password: string | null) => {
    const id = await one("insert into auth.users (name, email, email_verified) values ($1, $2, true) returning id v", [name, email]);
    if (password)
      await pg.query("insert into auth.accounts (user_id, account_id, provider_id, password) values ($1, $3, 'credential', $2)", [id, await hashPassword(password), id]);
    return id;
  };
  const uOem = await user("運営 太郎", "unei@example.test", passwords.oem);
  const uAdmin = await user("管理 花子", "kanri@example.test", passwords.admin);
  const uShoji = await user("商事 管理者", "shoji-admin@example.test", secret());
  const uKogyo = await user("工業 管理者", "kogyo-admin@example.test", secret());
  const mem = (u: string, scope: string, tid: string | null, role: string) =>
    pg.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')", [u, scope, partner, tid, role]);
  await mem(uOem, "partner", null, "partner_owner");
  await mem(uAdmin, "tenant", tS, "tenant_owner");
  await mem(uShoji, "tenant", tA, "tenant_owner");
  await mem(uKogyo, "tenant", tB, "tenant_owner");

  const O: DalContext = {
    admin: { user: { id: uOem, name: "運営 太郎", email: "unei@example.test" }, role: "partner_owner", session: { mode: "oem" } } as unknown as DalContext["admin"],
    isOem: true,
    db: { userId: uOem, partnerId: partner, tenantId: null },
  };
  const ten = (userId: string, tenantId: string): DalContext => ({
    admin: { user: { id: userId, name: "x", email: "x@example.test" }, role: "tenant_owner", session: { mode: "tenant", tenantId } } as unknown as DalContext["admin"],
    isOem: false,
    db: { userId, tenantId, partnerId: null },
  });
  const S = ten(uAdmin, tS);
  const A = ten(uShoji, tA);
  const B = ten(uKogyo, tB);

  // ---------------------------------------------------------------- 標準教材（運営が各社に提供）
  const versionOf: Record<string, string> = {};
  for (const slug of STANDARD) {
    const deck = JSON.parse(readFileSync(join(root, "standard-review", `${slug}.json`), "utf8")) as SlideDeck;
    const s = must(`標準教材 ${slug}`, await saveDraft(O, { courseId: null, deck, generatedBy: "manual", changeNote: "標準教材（サンプル）", outputKind: slug === "password-mfa" ? "both" : "slides" }));
    if (!("versionId" in s)) throw new Error("版がありません");
    await pg.query("update courses set slug = $1 where id = $2", [slug, s.courseId]);
    must(`提供 ${slug}`, await approveVersion(O, s.versionId));
    versionOf[slug] = s.versionId;
  }
  // 監修の印（運営が付ける）：2本を「監修済み」に
  await pg.query("update course_versions set supervision = 'supervised' where id = any($1::uuid[])", [[versionOf["phishing"], versionOf["password-mfa"]]]);

  // 全社共通の動画（パスワード管理）：手元の見本の MP4（video/out）を、模擬の R2 に置いたことにする
  const sample = JSON.parse(readFileSync(join(root, "video", "out", "password-mfa--d.chapters.json"), "utf8")) as { total_seconds: number; chapters: unknown[] };
  const mp4 = readFileSync(join(root, "video", "out", "password-mfa--d.mp4"));
  const { createHash } = await import("node:crypto");
  await pg.query(
    `insert into course_videos (course_version_id, partner_id, tenant_id, lesson_id, storage_path, sha256, size_bytes, duration_sec, chapters, voice_credit, render_seconds, rendered_at)
     values ($1, $2, null, 'password-mfa', $3, $4, $5, $6, $7::jsonb, 'VOICEVOX:No.7', 360, now() - interval '3 days')`,
    [versionOf["password-mfa"], partner, `videos/shared/${versionOf["password-mfa"]}/sample.mp4`, createHash("sha256").update(mp4).digest("hex"), mp4.length, sample.total_seconds, JSON.stringify(sample.chapters)],
  );

  // ---------------------------------------------------------------- サンプル株式会社：受講者・グループ
  const people = [
    ["山田 太郎", "yamada", "営業部"], ["鈴木 花子", "suzuki", "営業部"], ["佐藤 一郎", "sato", "総務部"], ["高橋 美咲", "takahashi", "総務部"],
    ["田中 健", "tanaka", "製造部"], ["伊藤 さくら", "ito", "製造部"], ["渡辺 大輔", "watanabe", "製造部"], ["中村 由美", "nakamura", "経理部"],
    ["小林 翔", "kobayashi", "営業部"], ["加藤 恵", "kato", "製造部"], ["吉田 誠", "yoshida", "管理部"], ["山本 彩", "yamamoto", "管理部"],
  ] as const;
  must("グループ", await createGroup(S, "営業部"));
  must("グループ", await createGroup(S, "管理職"));
  for (const [name, id, dept] of people)
    must(`受講者 ${name}`, await addMember(S, { name, email: `${id}@example.test`, department: dept, groups: dept === "営業部" ? ["営業部"] : id === "yoshida" || id === "yamamoto" ? ["管理職"] : [] }));
  const memberOf = async (tid: string, local: string) => one("select id v from members where tenant_id = $1 and email = $2", [tid, `${local}@example.test`]);
  const allGroup = async (tid: string) => one("select id v from groups where tenant_id = $1 and name = '全社員'", [tid]);

  // 標準教材のうち2本は承認済み（残りは「未承認（運営提供）」）
  for (const slug of ["phishing", "password-mfa", "security-policy"]) must(`承認 ${slug}`, await approveProvidedCourse(S, versionOf[slug]));

  // 社内規定（有効）：自社規定の差し込みに使う
  const pol = await createPolicy(S, { title: "情報セキュリティ基本規程（サンプル）", fileName: "sample-basic-policy.pdf", sha256: createHash("sha256").update("sample-basic-policy").digest("hex") });
  if (!pol.ok || !pol.id) throw new Error(`社内規定: ${"error" in pol ? pol.error : ""}`);
  await saveExtraction(S, pol.id, {
    title: "情報セキュリティ基本規程（サンプル）",
    text: "第8条（パスワード）パスワードは12文字以上とし、他のサービスと使い回さない。\n第9条（多要素認証）社外から業務システムに接続するときは、多要素認証を使う。\n第12条（電子メール）不審なメールを受け取ったときは、開かずに情報システム担当へ報告する。\n第15条（報告）情報セキュリティ事故またはそのおそれに気づいたときは、30分以内に上長と情報システム担当へ報告する。",
    rules: [
      { category: "password", value: "パスワードは12文字以上にし、他のサービスと使い回さない", articleRef: "第8条", sourceExcerpt: "パスワードは12文字以上とし、他のサービスと使い回さない。" },
      { category: "password", value: "社外から業務システムに接続するときは多要素認証を使う", articleRef: "第9条", sourceExcerpt: "社外から業務システムに接続するときは、多要素認証を使う。" },
      { category: "phishing", value: "不審なメールは開かずに情報システム担当へ報告する", articleRef: "第12条", sourceExcerpt: "不審なメールを受け取ったときは、開かずに情報システム担当へ報告する。" },
      { category: "incident_report", value: "事故やそのおそれに気づいたら30分以内に上長と情報システム担当へ報告する", articleRef: "第15条", sourceExcerpt: "情報セキュリティ事故またはそのおそれに気づいたときは、30分以内に上長と情報システム担当へ報告する。" },
    ],
  });
  const review = await getPolicyReview(S, pol.id);
  if (!review) throw new Error("社内規定の確認が読めません");
  must("社内規定の有効化", await saveReview(S, pol.id, {
    title: review.title,
    rules: review.rules.map((r) => ({ id: r.id, category: r.category, value: r.value, articleRef: r.articleRef, sourceExcerpt: r.sourceExcerpt, enabled: true })),
    activate: true,
  }));

  // ---------------------------------------------------------------- 配信と受講の様子
  const learner = async (tid: string, local: string): Promise<LearnerContext> => {
    const memberId = await memberOf(tid, local);
    return { memberId, tenantId: tid, partnerId: partner, name: local, tenantName: "", db: { memberId, tenantId: tid } };
  };
  const answers = async (versionId: string, wrong: number[]) => {
    const { rows } = await pg.query<{ answer_index: number; n: number }>("select answer_index, array_length(options, 1) n from quizzes where course_version_id = $1 order by position", [versionId]);
    return rows.map((r, i) => (wrong.includes(i) ? (r.answer_index + 1) % r.n : r.answer_index));
  };
  const study = async (ctx: LearnerContext, deliveryId: string, upTo: number | "all", quiz?: { versionId: string; wrong: number[] }) => {
    const c = await getMyCourse(ctx, deliveryId);
    if (!c) throw new Error("受講の画面が読めません");
    const n = upTo === "all" ? c.course.slides.length : upTo;
    for (let i = 1; i <= n; i++) await recordSlideView(ctx, deliveryId, i, 20 + ((i * 7) % 30));
    if (quiz) await submitQuiz(ctx, deliveryId, await answers(quiz.versionId, quiz.wrong));
  };
  const deliver = async (ctx: DalContext, tid: string, slug: string, due: number, mode: "slides" | "video" = "slides") => {
    const r = await createDelivery(ctx, { courseSlug: slug, groupIds: [await allGroup(tid)], dueOn: daysFromNow(due), autoRemind: true, learningMode: mode });
    if (!("ok" in r) || !r.ok) throw new Error(`配信 ${slug}: ${JSON.stringify(r).slice(0, 200)}`);
    return one("select id v from deliveries where tenant_id = $1 order by distributed_at desc limit 1", [tid]);
  };

  const d1 = await deliver(S, tS, "phishing", 20);
  const pv = versionOf["phishing"];
  // 完了6人（不合格からの受け直しを含む）・受講中3人・未受講3人（山田は途中まで）
  const plan: [string, number | "all", number[] | null][] = [
    ["sato", "all", []], ["takahashi", "all", [2]], ["tanaka", "all", [1, 4]], ["ito", "all", [3]], ["watanabe", "all", []], ["nakamura", "all", [2, 5]],
    ["kobayashi", 6, null], ["yamada", 4, null], ["kato", 2, null],
  ];
  for (const [who, upTo, wrong] of plan) {
    const ctx = await learner(tS, who);
    await study(ctx, d1, upTo, wrong ? { versionId: pv, wrong } : undefined);
    if (wrong && wrong.length >= 2) await submitQuiz(ctx, d1, await answers(pv, [])); // 不合格 → 受け直して合格
  }
  // 鈴木：スライドを最後まで見て、確認テストはまだ（確認テストの章で使う）
  await study(await learner(tS, "suzuki"), d1, "all");

  const d2 = await deliver(S, tS, "password-mfa", 30, "video");

  // 他社（統括ダッシュボード・企業ごとの集計用）
  const otherCompany = async (ctx: DalContext, tid: string, names: [string, string][], approveSlugs: string[], slug: string, results: (number[] | null)[]) => {
    for (const s of approveSlugs) must(`承認 ${s}`, await approveProvidedCourse(ctx, versionOf[s]));
    must("取り込み", await importMembersCsv(ctx, ["氏名,メールアドレス,部署,グループ", ...names.map(([n, e]) => `${n},${e}@example.test,,`)].join("\n")));
    const d = await deliver(ctx, tid, slug, 14);
    for (const [k, [, e]] of names.entries()) {
      const wrong = results[k];
      if (wrong === undefined) continue;
      const ctxL = await learner(tid, e);
      await study(ctxL, d, wrong ? "all" : 3, wrong ? { versionId: versionOf[slug], wrong } : undefined);
    }
  };
  await otherCompany(A, tA, [["商事 一郎", "shoji1"], ["商事 二郎", "shoji2"], ["商事 三郎", "shoji3"], ["商事 四郎", "shoji4"], ["商事 五郎", "shoji5"], ["商事 六郎", "shoji6"]], ["phishing", "incident-report"], "phishing", [[], [1], [2, 3], [1], null, []]);
  await otherCompany(B, tB, [["工業 一子", "kogyo1"], ["工業 二子", "kogyo2"], ["工業 三子", "kogyo3"], ["工業 四子", "kogyo4"], ["工業 五子", "kogyo5"]], ["password-mfa"], "password-mfa", [[0], [], [2], null, [1]]);

  // ---------------------------------------------------------------- API 使用量（サンプルの記録。実際の呼び出しはしていない）
  const generation = (tid: string | null, u: string, daysAgo: number) =>
    one(
      `insert into ai_generations (partner_id, tenant_id, user_id, keyword, model, status, attempts, input_tokens, output_tokens, duration_ms, created_at, finished_at, kind)
       values ($1, $2, $3, 'サンプル', 'claude-opus-5-5', 'succeeded', 1, 14000, 10000, 90000, now() - make_interval(days => $4::int), now() - make_interval(days => $4::int), $5) returning id v`,
      [partner, tid, u, daysAgo, tid ? "deck" : "standard_deck"],
    );
  const call = async (tid: string | null, u: string, feature: string, inTok: number, outTok: number, cost: number, daysAgo: number, withGeneration = false) =>
    pg.query(
      `insert into ai_api_calls (created_at, partner_id, tenant_id, user_id, feature, generation_id, requested_model, model, status, input_tokens, output_tokens, duration_ms, cost_usd)
       values (now() - make_interval(days => $1::int), $2, $3, $4, $5, $9, 'claude-opus-5-5', 'claude-opus-5-5', 'succeeded', $6, $7, 90000, $8)`,
      [daysAgo, partner, tid, u, feature, inTok, outTok, cost, withGeneration ? await generation(tid, u, daysAgo) : null],
    );
  // 今月（今日を含めて数日前まで）と先月の分
  const today = new Date().getDate();
  const thisMonth = (d: number) => Math.min(d, today - 1);
  await call(tS, uAdmin, "deck_generate", 14200, 9800, 0.31, thisMonth(4), true);
  await call(tS, uAdmin, "deck_customize", 9600, 3100, 0.12, thisMonth(3), true);
  await call(tS, uAdmin, "policy_transcribe", 8300, 2400, 0.02, thisMonth(5));
  await call(tS, uAdmin, "policy_extract", 8300, 1500, 0.07, thisMonth(5));
  await call(tA, uShoji, "deck_generate", 13900, 10100, 0.32, thisMonth(2), true);
  await call(tB, uKogyo, "deck_customize", 9900, 3300, 0.13, thisMonth(1), true);
  await call(null, uOem, "standard_deck", 15100, 11200, 0.35, thisMonth(3), true);
  await call(tS, uAdmin, "deck_generate", 14600, 10400, 0.33, today + 12, true);
  await call(tA, uShoji, "policy_extract", 8100, 1400, 0.07, today + 15);
  await call(null, uOem, "standard_deck", 14800, 10900, 0.34, today + 20, true);
  // 受講した人は「最終アクセス」あり（受講リンクで受講した日）
  await pg.query(
    `update members m set last_access_at = now() - make_interval(hours => (abs(hashtext(m.email)) % 72)), status = 'active'
      where exists (select 1 from enrollments e where e.member_id = m.id and (e.last_slide_index > 0 or e.completed_at is not null))`,
  );
  // 動画の書き出しの記録（全社共通の動画を1本・運営の依頼）
  const job = await one(
    `insert into render_jobs (created_at, partner_id, tenant_id, course_version_id, requested_by, content_hash, voice, output_key)
     values (now() - interval '3 days', $1, null, $2, $3, $4, '{"provider":"voicevox","speaker_name":"No.7","style_name":"アナウンス","credit":"VOICEVOX:No.7"}'::jsonb, $5) returning id v`,
    [partner, versionOf["password-mfa"], uOem, "0".repeat(64), `videos/shared/${versionOf["password-mfa"]}/sample.mp4`],
  ).catch((e: unknown) => {
    console.warn("書き出しの記録は入れませんでした", e instanceof Error ? e.message.slice(0, 120) : e);
    return null;
  });
  if (job) {
    await pg.query("insert into render_job_events (job_id, partner_id, tenant_id, created_at, status) values ($1, $2, null, now() - interval '3 days', 'queued')", [job, partner]);
    await pg.query(
      `insert into render_job_events (job_id, partner_id, tenant_id, created_at, status, duration_sec, size_bytes, render_seconds, chapters, course_video_id)
       select $1, $2, null, now() - interval '3 days' + interval '6 minutes', 'succeeded', $3, $4, 360, $5::jsonb, v.id from course_videos v where v.course_version_id = $6`,
      [job, partner, sample.total_seconds, mp4.length, JSON.stringify(sample.chapters), versionOf["password-mfa"]],
    );
  }

  // ---------------------------------------------------------------- 受講リンク・招待
  const linkOf = async (local: string, deliveryId: string) => {
    const r = await issueLearnerLink(S, await memberOf(tS, local), deliveryId);
    if (!r.ok) throw new Error(`受講リンク: ${r.error}`);
    return new URL(r.url).pathname;
  };
  const links = { yamada: await linkOf("yamada", d1), yamadaVideo: await linkOf("yamada", d2), suzuki: await linkOf("suzuki", d1) };
  // 新しい管理者の招待（招待メールからパスワードを設定する章で使う）
  const invited: { text: string }[] = [];
  must("招待", await inviteTenantAdmin(O, tS, { name: "新任 次郎", email: "shinki@example.test", role: "tenant_admin" }, {}, async (m) => {
    invited.push({ text: m.text });
    return { id: "manual-invite" };
  }));
  const invitePath = /https?:\/\/[^\s]+/.exec(invited[0]?.text ?? "")?.[0];
  if (!invitePath) throw new Error("招待のリンクがありません");

  // ---------------------------------------------------------------- 標的型メール訓練（第17章）：送信済みの訓練を1件（架空の文面。メールは送らない）
  {
    const { saveCampaign, sendCampaign, openTraining, setReported, getCampaign } = await import("@/lib/dal/phishing");
    const saved = must("訓練", await saveCampaign(S, {
      title: "11月 全社訓練（サンプル）",
      theme: "配送の不在通知",
      difficulty: "normal",
      senderKind: "public",
      senderName: "配送サービス お客様窓口",
      subject: "お荷物のお届けについて（ご不在のため持ち帰りました）",
      body: [
        "サンプル株式会社 ご担当者様",
        "",
        "お荷物をお届けにうかがいましたが、ご不在のため持ち帰りました。",
        "再配達のご希望は、下記からお手続きください。",
        "",
        "{{訓練リンク}}",
        "",
        "保管期限を過ぎたお荷物は、差出人へ返送します。",
        "",
        "配送サービス お客様窓口",
      ].join("\n"),
      hints: ["心当たりのない荷物の連絡", "保管期限で急がせている", "会社のアドレスに個人向けの配送の連絡が来ている"],
      reportGuide: "不審なメールは、総務部 情報システム担当（内線1234）へ",
      source: "manual",
    }));
    if (!("id" in saved)) throw new Error("訓練の id がありません");
    const sentText: Record<string, string> = {};
    must("訓練の送信", await sendCampaign(S, saved.id, { groupIds: [await allGroup(tS)], memberIds: [], noticeConfirmed: true }, async (msgs) => {
      for (const m of msgs) sentText[m.to] = m.text;
      return msgs.map((_, i) => ({ ok: true as const, id: `manual-phish-${i}` }));
    }));
    const tokenOf = (local: string) => /\/c\/([A-Za-z0-9_-]{43})\s/.exec(sentText[`${local}@example.test`] ?? "")?.[1] ?? "";
    for (const local of ["sato", "tanaka", "kobayashi"]) await openTraining(tokenOf(local), "click");
    for (const local of ["suzuki", "nakamura", "yoshida"]) await openTraining(tokenOf(local), "report_link");
    const detail = await getCampaign(S, saved.id);
    const ito = detail?.targets.find((t) => t.name === "伊藤 さくら");
    if (ito) must("報告済み", await setReported(S, ito.id, true));
  }

  const courses = await listCourses(S);
  console.log(`サンプルデータ：会社 3・標準教材 ${STANDARD.length}（サンプル株式会社の一覧 ${courses.length} 本）・受講者 ${people.length}・配信 ${[d1, d2].length}`);
  writeFileSync(
    secretsFile,
    JSON.stringify({ passwords, links, invite: { path: new URL(invitePath).pathname + new URL(invitePath).search, text: invited[0].text } }),
  );
  await pg.query("checkpoint");
  const dump = await pg.dumpDataDir("none");
  writeFileSync(outTar, Buffer.from(await dump.arrayBuffer()));
  await pg.close();
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
