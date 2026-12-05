/**
 * 教材スタジオ（OEM）で作った教材を標準教材として保存・編集・承認する流れの確認：npm run test:standard-studio
 * 組み込みの Postgres（PGlite）にマイグレーションを当て、アプリの DAL（lib/dal/courses・render-jobs）を
 * app_user（RLS つき）でそのまま動かす。Claude API は呼ばない（模擬の生成）。書き出し用のサーバーも模擬（HTTP）。
 * - 保存 → 編集 → 承認 → 各社から見える（別のパートナーの会社からも）
 * - 承認前の下書きは各社・パートナーの担当者（partner_consultant）から見えない・読めない
 * - 「スライドと動画」で作った版は承認で書き出しを依頼する（全社共通の動画）。スライドだけの版は依頼しない
 * - 下書きは消せる。承認済みの版は消せない。会社の管理者は標準教材を書けない
 * - 出典は標準教材と同じ形（スライドの出典・動画の最後の出典）
 * テスト用のデータは、この中だけの会社・パートナー（test-studio-*）に入れる（デモの会社は使わない）
 */
import { createServer } from "node:http";
import { join } from "node:path";

import type Anthropic from "@anthropic-ai/sdk";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

// 本物の API キー・DB・R2 は使わない
process.env.ANTHROPIC_API_KEY = "test-dummy-key-never-used";
process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
process.env.ANTHROPIC_MODEL = "claude-opus-5-5";
process.env.AI_MAX_ATTEMPTS = "1";
delete process.env.AI_FALLBACK_MODELS;
process.env.RENDER_WORKER_SECRET = "test-worker-secret-0123456789";
process.env.RENDER_CALLBACK_SECRET = "test-callback-secret-0123456789";
process.env.R2_BUCKET = "test-bucket";
process.env.R2_ENDPOINT = "http://127.0.0.1:9";
process.env.R2_ACCESS_KEY_ID = "test";
process.env.R2_SECRET_ACCESS_KEY = "test";
process.env.APP_BASE_URL = "http://localhost:3100";
delete process.env.RENDER_CALLBACK_URL;

const root = process.cwd();
let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};

// ---------------------------------------------------------------- 模擬の生成（Claude API は呼ばない）
type Sec = "intro" | "incident" | "risk" | "rule" | "summary";
const SENT = "これはテスト用のナレーションの一文で、受講者に向けて内容をわかりやすく丁寧に話します。";
const keyed = (p: string, xs: unknown[]) => Object.fromEntries(xs.map((x, i) => [`${p}${String(i + 1).padStart(2, "0")}`, x]));
const q = (i: number) => ({
  category: "phishing", question: `問題${i}：この場面でどうしますか。`, options: ["A", "B", "C", "D"], answer_index: i % 4,
  explanation: "正解の理由です。", option_explanations: ["a", "b", "c", "d"],
});
const secs: Sec[] = ["intro", "incident", "risk", "rule", "summary"];
const GEN_OUTPUT = JSON.stringify({
  title: "テスト用の標準教材", description: "教材スタジオのテスト", estimated_minutes: 8,
  slides: keyed("s", secs.map((s, i) => ({
    section: s, layout: "bullets", title: `スライド${i + 1}`, bullets: ["要点その1", "要点その2"], emphasis: [],
    narration: SENT.repeat(3), public_sources: s === "rule" || s === "incident" ? ["ipa_6rules"] : [], from_instruction: false, policy_rules: [],
  }))),
  quiz: keyed("q", [1, 2, 3, 4, 5].map(q)),
  spare_quiz: keyed("x", [91, 92].map(q)),
});
function mockClient(text: string) {
  let calls = 0;
  const client = {
    beta: { messages: { stream(params: { model: string }) {
      calls++;
      return {
        on(ev: string, cb: (t: string) => void) { if (ev === "text") cb(text); return this; },
        async finalMessage() {
          return { id: "msg_mock", type: "message", role: "assistant", model: params.model, stop_reason: "end_turn", content: [{ type: "text", text }],
            usage: { input_tokens: 10, output_tokens: 10, cache_creation: null, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, iterations: null } };
        },
      };
    } } },
  };
  return { client: client as unknown as Anthropic, calls: () => calls };
}

async function main() {
  // ============================================================== DB（PGlite）をアプリの接続として使う
  const pg = new PGlite();
  await migrate(drizzle(pg), { migrationsFolder: join(root, "db", "migrations") });
  const pdb = drizzle(pg);
  // アプリの DB 接続（lib/db の withDbContext）を、PGlite の app_user（RLS つき）に差し替える
  const g = globalThis as unknown as { __ismsDb?: unknown; __ismsDbChecked?: Promise<void> };
  g.__ismsDbChecked = Promise.resolve();
  g.__ismsDb = {
    transaction: <T>(fn: (tx: unknown) => Promise<T>) =>
      pdb.transaction(async (tx) => {
        await tx.execute(sql`set local role app_user`);
        // node-postgres と同じく rowCount を返す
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
  const partner = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-studio-p', 'テスト用パートナー', 'テスト', true) returning id v");
  const other = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-studio-q', '別のテスト用パートナー', '別', true) returning id v");
  const tenant = async (p: string, slug: string) =>
    one(`insert into tenants (partner_id, slug, display_name, industry, plan_code, status, employee_count) values ($1, $2, $3, 'テスト', 'monitor', 'active', 10) returning id v`,
      [p, slug, `${slug} 株式会社`]);
  const tenantA = await tenant(partner, "test-studio-a");
  const tenantQ = await tenant(other, "test-studio-z");
  const users = {
    owner: "00000000-0000-4000-8000-0000000000c1",
    consultant: "00000000-0000-4000-8000-0000000000c2",
    adminA: "00000000-0000-4000-8000-0000000000c3",
    adminQ: "00000000-0000-4000-8000-0000000000c4",
  };
  for (const [name, id] of Object.entries(users)) await pg.query("insert into auth.users (id, name, email) values ($1, $2, $3)", [id, name, `${name}@studio.test`]);
  const mem = (user: string, scope: string, pid: string, tid: string | null, role: string) =>
    pg.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')", [user, scope, pid, tid, role]);
  await mem(users.owner, "partner", partner, null, "partner_owner");
  await mem(users.consultant, "partner", partner, null, "partner_consultant");
  await mem(users.adminA, "tenant", partner, tenantA, "tenant_admin");
  await mem(users.adminQ, "tenant", other, tenantQ, "tenant_admin");

  type Ctx = import("@/lib/dal/context").DalContext;
  const oem = (userId: string): Ctx => ({ admin: { session: { mode: "oem" } } as unknown as Ctx["admin"], isOem: true, db: { userId, partnerId: partner, tenantId: null } });
  const ten = (userId: string, tenantId: string): Ctx => ({ admin: { session: { mode: "tenant", tenantId } } as unknown as Ctx["admin"], isOem: false, db: { userId, tenantId, partnerId: null } });
  const O = oem(users.owner);
  const C = oem(users.consultant);
  const A = ten(users.adminA, tenantA);
  const Q = ten(users.adminQ, tenantQ);

  // 模擬の書き出し用サーバー（202 を返して、受け取った本文を残す）
  const received: { tenantId: string | null; lesson: { public_sources: string[]; slides: { title: string }[] } }[] = [];
  const worker = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.headers.authorization !== `Bearer ${process.env.RENDER_WORKER_SECRET}`) return void res.writeHead(401).end();
      received.push(JSON.parse(raw));
      res.writeHead(202).end();
    });
  });
  await new Promise<void>((r) => worker.listen(0, "127.0.0.1", r));
  process.env.RENDER_WORKER_URL = `http://127.0.0.1:${(worker.address() as { port: number }).port}`;

  const { generateDeck } = await import("@/lib/ai/generate");
  const { saveDraft, getVersion, listCourses, discardDraft } = await import("@/lib/dal/courses");
  const { approveAndRequestRender } = await import("@/lib/dal/render-jobs");
  const { withDbContext } = await import("@/lib/db");
  const { deckSourceList } = await import("@/lib/sources");
  const visible = async (ctx: Ctx, courseId: string) => (await listCourses(ctx)).find((c) => c.courseId === courseId) ?? null;
  const rawCount = (ctx: Ctx, table: "slides" | "quizzes" | "course_versions", versionId: string) =>
    withDbContext(ctx.db, async (tx) => {
      const col = table === "course_versions" ? sql`id` : sql`course_version_id`;
      const { rows } = await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.raw(`public.${table}`)} where ${col} = ${versionId}`);
      return rows[0].n;
    });

  // ============================================================== 1. 生成 → 下書きとして保存
  console.log("\n■ 教材スタジオで生成して、下書きとして保存");
  const m = mockClient(GEN_OUTPUT);
  const gen = await generateDeck({ keyword: "標的型メール", options: { length: "short", quizCount: 5, audience: "all" } }, () => {}, undefined, { client: m.client });
  check("模擬の生成（Claude API は呼ばない）で教材ができる", gen.status === "succeeded" && m.calls() === 1 && gen.deck?.slides.length === 5, gen.error ?? "");
  const deck = gen.deck!;
  const s1 = await saveDraft(O, { courseId: null, deck, generatedBy: "ai", changeNote: "AI で生成", outputKind: "both" });
  check("運営（パートナーの管理者）が標準教材の下書きとして保存できる", s1.ok);
  if (!s1.ok) throw new Error(s1.error);
  const v1 = await getVersion(O, s1.versionId);
  check("保存した版は標準教材・下書き・「スライドと動画」", v1?.scope === "standard" && v1.status === "draft" && v1.outputKind === "both");
  const oemRow = await visible(O, s1.courseId);
  check("監修教材ライブラリ（運営）に下書きとして並ぶ", oemRow !== null && oemRow.current === null && oemRow.draft?.versionId === s1.versionId);

  console.log("\n■ 承認前は各社から見えない");
  check("会社の管理者：一覧に出ない", (await visible(A, s1.courseId)) === null);
  check("会社の管理者：版の ID が分かっても読めない", (await getVersion(A, s1.versionId)) === null);
  check("会社の管理者：スライド・問題・版の行も読めない（RLS）",
    (await rawCount(A, "slides", s1.versionId)) === 0 && (await rawCount(A, "quizzes", s1.versionId)) === 0 && (await rawCount(A, "course_versions", s1.versionId)) === 0);
  check("別のパートナーの会社からも見えない", (await visible(Q, s1.courseId)) === null && (await getVersion(Q, s1.versionId)) === null);
  check("パートナーの担当者（管理者でない）からも見えない", (await getVersion(C, s1.versionId)) === null);
  const cSave = await saveDraft(C, { courseId: null, deck, generatedBy: "manual", changeNote: "x" });
  check("パートナーの担当者（管理者でない）は標準教材を保存できない", !cSave.ok);
  const tenantWrite = await withDbContext(A.db, (tx) =>
    tx.execute(sql`insert into public.courses (scope, slug, title, keyword) values ('standard', 'x-forbidden', 'x', 'x')`)).then(() => true, () => false);
  check("会社の管理者は標準教材を作れない（RLS）", !tenantWrite);

  // ============================================================== 2. 編集（直感編集で直して保存）
  console.log("\n■ 下書きを開いて編集");
  const opened = await getVersion(O, s1.versionId);
  const edited = { ...opened!.deck, slides: opened!.deck.slides.map((s, i) => (i === 1 ? { ...s, title: "直したスライドの題名" } : s)) };
  const s2 = await saveDraft(O, { courseId: s1.courseId, deck: edited, generatedBy: "manual", changeNote: "編集" });
  const v2 = await getVersion(O, s1.versionId);
  check("同じ下書き（第1版）に上書きされる", s2.ok && s2.versionId === s1.versionId && s2.versionNo === 1);
  check("編集した内容が残る・作るもの（スライドと動画）はそのまま", v2?.deck.slides[1].title === "直したスライドの題名" && v2?.outputKind === "both");
  check("編集の後も各社からは見えない", (await getVersion(A, s1.versionId)) === null);

  // ============================================================== 3. 承認 → 書き出しの依頼 → 各社から見える
  console.log("\n■ 承認（確認済み・監修前）と動画の書き出し");
  const cApprove = await approveAndRequestRender(C, s1.versionId);
  check("パートナーの担当者（管理者でない）は承認できない", !cApprove.ok);
  const ap = await approveAndRequestRender(O, s1.versionId);
  check("運営が承認できる", ap.ok, ap.error ?? "");
  check("「スライドと動画」で作った版は、承認で書き出しを依頼する", ap.render?.ok === true && ap.render.ok && ap.render.status === "rendering" && received.length === 1);
  check("書き出しの依頼は全社共通（会社なし）", received[0]?.tenantId === null);
  const job = await one<string>("select tenant_id::text v from render_jobs where course_version_id = $1", [s1.versionId]);
  check("書き出しの記録も会社なし（全社共通の動画）", job === null);
  const after = await getVersion(O, s1.versionId);
  check("承認した版は確認済み（監修前）", after?.status === "approved" && after.supervision === "unsupervised");
  const rowA = await visible(A, s1.courseId);
  check("会社の管理者の教材ライブラリに標準教材として並ぶ", rowA?.scope === "standard" && rowA.current?.versionId === s1.versionId && rowA.current?.supervision === "unsupervised");
  const readA = await getVersion(A, s1.versionId);
  check("会社の管理者が中身を読める（編集した内容）", readA?.deck.slides[1].title === "直したスライドの題名" && readA.deck.quiz.length === 5);
  check("別のパートナーの会社にも並ぶ（全社共通）", (await visible(Q, s1.courseId))?.current?.versionId === s1.versionId);

  console.log("\n■ 出典（標準教材と同じ形）");
  const src = deckSourceList(readA!.deck.slides);
  check("スライドに公開資料の出典が付く", readA!.deck.slides.some((s) => (s.sources ?? []).some((x) => x.kind === "public")));
  check("動画の下に出す出典の一覧ができる（「〜を基に作成」）", src.public.length === 1 && src.public[0].includes("を基に作成"), src.public[0] ?? "");
  check("動画の最後に出す出典を書き出し用のサーバーに渡す", received[0]?.lesson.public_sources.length === 1 && received[0].lesson.public_sources[0] === src.public[0]);

  // ============================================================== 4. 消す
  console.log("\n■ 下書きを消す・承認済みは消せない");
  check("承認済みの版は消せない（下書きを捨てる操作）", !(await discardDraft(O, s1.versionId)) && (await getVersion(O, s1.versionId))?.status === "approved");
  const delApproved = await withDbContext(O.db, (tx) => tx.execute(sql`delete from public.course_versions where id = ${s1.versionId}`)).then(() => true, () => false);
  check("承認済みの版は DB でも消せない", !delApproved || (await rawCount(O, "course_versions", s1.versionId)) === 1);
  const rev = await saveDraft(O, { courseId: s1.courseId, deck: edited, generatedBy: "manual", changeNote: "改訂", outputKind: "slides" });
  check("承認済みの教材を改訂すると第2版の下書きになる", rev.ok && rev.versionNo === 2);
  if (!rev.ok) throw new Error(rev.error);
  check("改訂の下書きは各社から見えない（第1版のまま）", (await getVersion(A, rev.versionId)) === null && (await visible(A, s1.courseId))?.draft === null);
  check("改訂の下書きを消せる", (await discardDraft(O, rev.versionId)) && (await getVersion(O, rev.versionId)) === null);
  const fresh = await saveDraft(O, { courseId: null, deck, generatedBy: "ai", changeNote: "AI で生成", outputKind: "slides" });
  if (!fresh.ok) throw new Error(fresh.error);
  check("会社の管理者は運営の下書きを消せない", !(await discardDraft(A, fresh.versionId)));
  check("一度も承認していない下書きを消すと、ライブラリから外れる", (await discardDraft(O, fresh.versionId)) && (await visible(O, fresh.courseId)) === null);

  console.log("\n■ スライドだけで作った版");
  const only = await saveDraft(O, { courseId: null, deck, generatedBy: "ai", changeNote: "AI で生成", outputKind: "slides" });
  if (!only.ok) throw new Error(only.error);
  const before = received.length;
  const ap2 = await approveAndRequestRender(O, only.versionId);
  check("スライドだけの版は、承認しても書き出しを依頼しない（あとから「動画にする」）", ap2.ok && ap2.render === undefined && received.length === before);

  worker.close();
  console.log(failures === 0 ? "\nすべて成功しました" : `\n${failures} 件失敗しました`);
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
