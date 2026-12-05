/**
 * 動画の書き出しの依頼・完了の受け取りの自動テスト（書き出し用のサーバーは模擬。Claude API・R2・メールは使わない）。
 *
 *   npm run test:render
 *
 * 1. 受け渡しの形：教材の中身（チャプター・正解を渡さない）、署名、完了の知らせの読み取り
 * 2. 組み込みの Postgres（PGlite）＋模擬の書き出し用サーバー（HTTP）＋アプリの受け口（HTTP）で、
 *    依頼 → サーバーが 202 → 完了の知らせ → course_videos に登録・メール、の流れを通す
 * 3. 失敗（サーバーの失敗の知らせ・サーバーが受け付けない・R2 に動画がない）、同時に1本まで、時間切れ、
 *    プランでの拒否、古い版での拒否、署名の誤り・重複の知らせ、他社から見えないこと、追記のみ、内容が古い印
 * 1つでも失敗すると終了コード 1。
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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

const WORKER_SECRET = "worker-secret-for-test-0123456789";
const CALLBACK_SECRET = "callback-secret-for-test-0123456789";

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => (s += c));
    req.on("end", () => resolve(s));
  });
/** キーの順番によらない比べ方（DB の jsonb はキーを並べ替えるため） */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : x);
const listen = (srv: Server) =>
  new Promise<number>((resolve) => srv.listen(0, "127.0.0.1", () => resolve((srv.address() as AddressInfo).port)));

async function main() {
  const { buildRenderLesson, parseCallback, signBody, verifySignature, lessonChapters, renderConfig, renderCostUsd } =
    await import("@/lib/render/contract");
  const { handleRenderCallback, retryAfterSeconds, retryDueRenders, startRender } = await import("@/lib/render/service");
  type RenderStore = import("@/lib/render/service").RenderStore;
  type RenderRequest = import("@/lib/render/contract").RenderRequest;
  type SlideDeck = import("@/lib/types").SlideDeck;

  // ============================================================== 1. 受け渡しの形
  console.log("■ 受け渡しの形");
  const deck: SlideDeck = {
    keyword: "テスト",
    title: "テストの教材",
    description: "説明です。",
    estimated_minutes: 5,
    slides: [
      { title: "はじめの話", bullets: ["a", "b"], narration: "読み上げ1", layout: "bullets", sources: [{ kind: "public", key: "ipa_5rules", title: "古い名前" }] },
      { title: "まとめの前", bullets: ["c"], narration: "読み上げ2", emphasis: ["c"] },
    ],
    quiz: [{ question: "Q1", options: ["x", "y"], answer_index: 1, explanation: "正解の説明" }],
  };
  const lesson = buildRenderLesson(deck, { lessonId: "test-v1--shared" });
  expectEq("チャプター：はじめに → スライドごと → まとめ", lesson.chapters.map((c) => c.title), ["はじめに", "はじめの話", "まとめの前", "まとめ"]);
  expectEq("ナレーションの台本は版のスライドのもの", lesson.slides.map((s) => s.narration), ["読み上げ1", "読み上げ2"]);
  expectEq("確認テストの正解・解説は渡さない", JSON.stringify(lesson.quiz).includes("answer_index") || JSON.stringify(lesson.quiz).includes("正解の説明"), false);
  expectEq("出典は「〜を基に作成」の形（古い key は今の名前）", lesson.public_sources.length === 1 && lesson.public_sources[0].includes("6か条") && lesson.public_sources[0].endsWith("を基に作成"), true);
  expectEq("lessonChapters の数", lessonChapters([{ title: "x" }]).length, 3);
  const sig = signBody('{"a":1}', CALLBACK_SECRET);
  expectEq("署名：正しい鍵で通る", verifySignature('{"a":1}', sig, CALLBACK_SECRET), true);
  expectEq("署名：本文が1文字違えば通らない", verifySignature('{"a":2}', sig, CALLBACK_SECRET), false);
  expectEq("署名：鍵が違えば通らない", verifySignature('{"a":1}', sig, "other-secret-0123456789"), false);
  expectEq("署名：なし → 通らない", verifySignature('{"a":1}', null, CALLBACK_SECRET), false);
  const jobX = "11111111-2222-4333-8444-555555555555";
  expectEq("知らせ：完了なのに長さ・大きさ・チャプターがない → 読めない", parseCallback(JSON.stringify({ jobId: jobX, status: "succeeded" })), null);
  expectEq("知らせ：チャプターが動画より長い → 読めない", parseCallback(JSON.stringify({
    jobId: jobX, status: "succeeded", durationSec: 10, sizeBytes: 5, renderSeconds: 1, chapters: [{ index: 0, title: "x", start: 0, end: 30 }], error: null,
  })), null);
  expectEq("知らせ：jobId が UUID でない → 読めない", parseCallback(JSON.stringify({ jobId: "x", status: "failed" })), null);
  expectEq("知らせ：失敗は長さなしでも読める", parseCallback(JSON.stringify({ jobId: jobX, status: "failed", error: "out of memory" }))?.error, "out of memory");
  expectEq("設定：鍵が短い → 使えない", renderConfig({ RENDER_WORKER_URL: "https://w.example", RENDER_WORKER_SECRET: "short", RENDER_CALLBACK_SECRET: CALLBACK_SECRET }), null);
  expectEq("設定：http は手元だけ", renderConfig({ RENDER_WORKER_URL: "http://w.example", RENDER_WORKER_SECRET: WORKER_SECRET, RENDER_CALLBACK_SECRET: CALLBACK_SECRET }), null);
  expectEq("料金の見込み：既定は1時間 0.63 ドル（8 vCPU・16GiB。30分で 0.315）", renderCostUsd(1800, {}), 0.315);
  const win = { retryMinSec: 30, retryMaxSec: 600 };
  expectEq("Retry-After：120 秒はそのまま・短すぎ／長すぎは範囲に収める・なければ 120 秒",
    [retryAfterSeconds("120", win), retryAfterSeconds("5", win), retryAfterSeconds("99999", win), retryAfterSeconds(null, win), retryAfterSeconds("abc", win)],
    [120, 30, 600, 120, 120]);
  expectEq("料金の見込み：単価は設定で変えられる", renderCostUsd(3600, { RENDER_COST_USD_PER_HOUR: "1.5" }), 1.5);

  // ============================================================== 2. DB と模擬のサーバー
  console.log("\n■ DB（PGlite）の準備");
  const db = new PGlite();
  await migrate(drizzle(db), { migrationsFolder: join(root, "db", "migrations") });
  await db.exec(readFileSync(join(root, "db", "seed.sql"), "utf8"));
  const one = async <T = string>(q: string, params: unknown[] = []) => (await db.query<{ v: T }>(q, params)).rows[0]?.v as T;
  const partner = await one("select id v from partners where slug = 'demo'");
  const tenantA = await one("select id v from tenants where slug = 'smart-flow'");
  const tenantB = await one("select id v from tenants where slug = 'chiyoda'");
  const other = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('other-r', '別のパートナー', '別', true) returning id v");
  const users = {
    adminA: "00000000-0000-4000-8000-0000000000b1",
    viewerA: "00000000-0000-4000-8000-0000000000b2",
    adminB: "00000000-0000-4000-8000-0000000000b3",
    oem: "00000000-0000-4000-8000-0000000000b4",
    otherOem: "00000000-0000-4000-8000-0000000000b5",
  };
  for (const [name, id] of Object.entries(users)) {
    await db.query("insert into auth.users (id, name, email) values ($1, $2, $3)", [id, name, `${name}@render.test`]);
  }
  const mem = (user: string, scope: string, pid: string, tid: string | null, role: string) =>
    db.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')", [user, scope, pid, tid, role]);
  await mem(users.adminA, "tenant", partner, tenantA, "tenant_admin");
  await mem(users.viewerA, "tenant", partner, tenantA, "tenant_viewer");
  await mem(users.adminB, "tenant", partner, tenantB, "tenant_admin");
  await mem(users.oem, "partner", partner, null, "partner_owner");
  await mem(users.otherOem, "partner", other, null, "partner_owner");
  type Ctx = { userId?: string; partnerId?: string; tenantId?: string };
  const A: Ctx = { userId: users.adminA, tenantId: tenantA };
  const AV: Ctx = { userId: users.viewerA, tenantId: tenantA };
  const B: Ctx = { userId: users.adminB, tenantId: tenantB };
  const O: Ctx = { userId: users.oem, partnerId: partner };
  const X: Ctx = { userId: users.otherOem, partnerId: other };

  // PGlite は接続が1つなので、トランザクションが混ざらないよう1つずつ動かす
  let chain: Promise<unknown> = Promise.resolve();
  function as<T>(ctx: Ctx, fn: () => Promise<T>, commit = true): Promise<T> {
    const run = async () => {
      await db.exec("begin; set local role app_user;");
      try {
        await db.query(
          `select set_config('app.user_id', $1, true), set_config('app.partner_id', $2, true),
                  set_config('app.tenant_id', $3, true), set_config('app.member_id', '', true)`,
          [ctx.userId ?? "", ctx.partnerId ?? "", ctx.tenantId ?? ""]);
        const r = await fn();
        await db.exec(commit ? "commit" : "rollback");
        return r;
      } catch (e) {
        await db.exec("rollback");
        throw e;
      }
    };
    const p = chain.then(run, run);
    chain = p.catch(() => undefined);
    return p;
  }
  const errorOf = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return "ok";
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };

  // 標準教材の今の版（seed）と、その中身
  const std = (await db.query<{ version_id: string; course_id: string }>(
    "select c.current_version_id version_id, c.id course_id from courses c where c.scope = 'standard' and c.current_version_id is not null order by c.slug limit 1")).rows[0];
  const std2 = (await db.query<{ version_id: string }>(
    "select c.current_version_id version_id from courses c where c.scope = 'standard' and c.current_version_id is not null order by c.slug offset 1 limit 1")).rows[0];
  const deckOf = async (versionId: string): Promise<SlideDeck> => {
    const slides = (await db.query<{ title: string; bullets: string[]; narration: string }>(
      "select title, bullets, narration from slides where course_version_id = $1 order by position", [versionId])).rows;
    const quiz = (await db.query<{ question: string; options: string[]; answer_index: number }>(
      "select question, options, answer_index from quizzes where course_version_id = $1 order by position", [versionId])).rows;
    return { keyword: "k", title: "標準教材", description: "", estimated_minutes: 10, slides, quiz };
  };
  const HASH = "a".repeat(64);

  // 模擬の R2（書き出し先の鍵 → 大きさとメタデータ）とメール
  const r2 = new Map<string, { size: number; metadata: Record<string, string> }>();
  const mails: { to: string; subject: string }[] = [];

  function store(ctx: Ctx | null): RenderStore {
    return {
      request: (versionId, voice, timeoutMinutes, contentHash) =>
        as(ctx ?? {}, async () => {
          const r = (await db.query<{ job_id: string; tenant_id: string | null; content_hash: string; output_key: string }>(
            "select * from app.request_render($1, $2, $3, $4)", [versionId, voice, timeoutMinutes, contentHash])).rows[0];
          return { jobId: r.job_id, tenantId: r.tenant_id, contentHash: r.content_hash, outputKey: r.output_key };
        }),
      mark: (jobId, status, error) =>
        as({}, async () => (await db.query<{ v: boolean }>("select app.render_job_mark($1, $2, $3) v", [jobId, status, error])).rows[0].v),
      target: (jobId) =>
        as({}, async () => {
          const r = (await db.query<{ output_key: string; status: string }>("select * from app.render_job_target($1)", [jobId])).rows[0];
          return r ? { outputKey: r.output_key, status: r.status } : null;
        }),
      finish: (jobId, cb, sha256, credit) =>
        as({}, async () => {
          const r = (await db.query<{ applied: boolean; status: string; requester_email: string | null; requester_name: string | null; course_title: string; version_no: number }>(
            "select * from app.render_job_finish($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            [jobId, cb.status, cb.durationSec, cb.sizeBytes, cb.renderSeconds, cb.chapters ? JSON.stringify(cb.chapters) : null, cb.error, sha256, credit])).rows[0];
          return { applied: r.applied, status: r.status, requesterEmail: r.requester_email, requesterName: r.requester_name, courseTitle: r.course_title, versionNo: r.version_no };
        }),
      defer: (jobId, secs, max, payload) =>
        as({}, async () => {
          const r = (await db.query<{ status: string; attempt: number; retry_at: Date | null }>(
            "select * from app.render_job_defer($1, $2, $3, $4)", [jobId, secs, max, JSON.stringify(payload)])).rows[0];
          return { status: r.status, attempt: r.attempt, retryAt: r.retry_at ? new Date(r.retry_at).toISOString() : null };
        }),
      claimDue: (limit, lease) =>
        as({}, async () => (await db.query<{ job_id: string; attempt: number; payload: RenderRequest | null }>(
          "select * from app.render_jobs_claim_due($1, $2)", [limit, lease])).rows.map((r) => ({ jobId: r.job_id, attempt: r.attempt, payload: r.payload }))),
    };
  }

  // アプリの受け口（/api/render/callback と同じ処理）
  const app = createServer(async (req, res) => {
    const raw = await readBody(req);
    const out = await handleRenderCallback(raw, (req.headers["x-render-signature"] as string | undefined) ?? null, {
      store: store(null),
      callbackSecret: CALLBACK_SECRET,
      headObject: async (key) => r2.get(key) ?? null,
      hashObject: async () => "b".repeat(64),
      sendMail: async (msg) => void mails.push({ to: msg.to, subject: msg.subject }),
      libraryUrl: "http://127.0.0.1/admin/courses",
      voiceCredit: "VOICEVOX:No.7",
    });
    res.writeHead(out.status, { "content-type": "application/json" }).end(JSON.stringify(out.body));
  });
  const appPort = await listen(app);
  const callbackUrl = `http://127.0.0.1:${appPort}/api/render/callback`;

  // 模擬の書き出し用サーバー：mode に応じて、受け付けて完了・失敗を知らせる／受け付けない／知らせを保留する
  type Mode = "succeed" | "fail" | "refuse" | "hold" | "busy";
  let mode: Mode = "succeed";
  const received: RenderRequest[] = [];
  const authSeen: string[] = [];
  const held: RenderRequest[] = [];
  let pending: Promise<unknown> = Promise.resolve();
  const sendCallback = async (body: Record<string, unknown>, signature?: string) => {
    const raw = JSON.stringify(body);
    const r = await fetch(callbackUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-render-signature": signature ?? signBody(raw, CALLBACK_SECRET) },
      body: raw,
    });
    return { status: r.status, body: (await r.json()) as { ok: boolean; applied?: boolean } };
  };
  const okBody = (req: RenderRequest, extra: Record<string, unknown> = {}) => ({
    jobId: req.jobId, status: "succeeded", durationSec: 120.5, sizeBytes: 1234567, renderSeconds: 300,
    chapters: req.lesson.chapters.map((c, i) => ({ index: c.index, title: c.title, start: i * 10, end: i * 10 + 10 })), error: null, ...extra,
  });
  const worker = createServer(async (req, res) => {
    const raw = await readBody(req);
    authSeen.push(String(req.headers.authorization ?? ""));
    if (req.url !== "/render" || req.headers.authorization !== `Bearer ${WORKER_SECRET}`) {
      res.writeHead(401).end();
      return;
    }
    const body = JSON.parse(raw) as RenderRequest;
    received.push(body);
    if (mode === "refuse") {
      res.writeHead(503).end();
      return;
    }
    if (mode === "busy") {
      res.writeHead(429, { "retry-after": "120" }).end();
      return;
    }
    res.writeHead(202).end();
    if (mode === "hold") {
      held.push(body);
      return;
    }
    const m = mode;
    // 202 を返したあとに知らせる（アプリが「書き出し中」にした後にも、前にも来うる）
    pending = (async () => {
      await new Promise((r) => setTimeout(r, 30));
      if (m === "succeed") r2.set(body.output.key, { size: 1234567, metadata: {} });
      await sendCallback(m === "fail" ? { jobId: body.jobId, status: "failed", error: "書き出し中にメモリが足りなくなりました" } : okBody(body));
    })();
  });
  const workerPort = await listen(worker);
  // 確認のため、依頼し直すまでの秒数は 0 秒（Retry-After を 0 に収める）・上限は3回
  const config = {
    workerUrl: `http://127.0.0.1:${workerPort}`, workerSecret: WORKER_SECRET, callbackSecret: CALLBACK_SECRET, timeoutMinutes: 120,
    retryMaxAttempts: 3, retryMinSec: 0, retryMaxSec: 0,
  };
  const retry = () => retryDueRenders({ store: store(null), config, fetch });
  const start = (ctx: Ctx, versionId: string, deckIn?: SlideDeck) =>
    deckOf(versionId).then((d) =>
      startRender({ store: store(ctx), config, bucket: "test-bucket", callbackUrl, fetch },
        { versionId, deck: deckIn ?? d, lessonId: "std-v1--test", contentHash: HASH }));
  const statusOf = (jobId: string) => one("select app.render_job_status($1) v", [jobId]);
  const jobsSeenBy = (ctx: Ctx) => as(ctx, async () => (await db.query<{ job_id: string; tenant_id: string | null }>("select * from app.render_jobs_list(null)")).rows, false);

  try {
    // ------------------------------------------------------------ 依頼 → 完了
    console.log("\n■ 依頼 → サーバーが受け付け → 完了の知らせ");
    const r1 = await start(A, std.version_id);
    await pending;
    if (!r1.ok) throw new Error(`依頼できませんでした：${r1.error}`);
    const req1 = received.at(-1)!;
    expectEq("サーバーへの依頼：Bearer の鍵つき", authSeen.at(-1), `Bearer ${WORKER_SECRET}`);
    expectEq("依頼の中身：jobId・会社・版・ハッシュ・保存先・知らせの宛先", {
      job: req1.jobId === r1.jobId, tenant: req1.tenantId, version: req1.courseVersionId === std.version_id, hash: req1.contentHash,
      key: req1.output.key.startsWith(`videos/${tenantA}/${std.version_id}/`), bucket: req1.output.bucket, cb: req1.callbackUrl === callbackUrl,
      voice: req1.voice.credit,
    }, { job: true, tenant: tenantA, version: true, hash: HASH, key: true, bucket: "test-bucket", cb: true, voice: "VOICEVOX:No.7" });
    expectEq("依頼の中身：スライドの数 = 版のスライドの数", req1.lesson.slides.length, Number(await one("select count(*)::int v from slides where course_version_id = $1", [std.version_id])));
    expectEq("完了の知らせで「完了」になる", await statusOf(r1.jobId), "succeeded");
    expectEq("状態の記録：待ち → 書き出し中／完了（追記のみ）",
      (await db.query<{ status: string }>("select status from render_job_events where job_id = $1 order by id", [r1.jobId])).rows.map((r) => r.status).filter((s) => s !== "rendering"),
      ["queued", "succeeded"]);
    const video = (await db.query<{ tenant_id: string; storage_path: string; sha256: string; voice_credit: string; render_seconds: number; chapters: unknown[] }>(
      "select tenant_id, storage_path, sha256, voice_credit, render_seconds, chapters from course_videos where course_version_id = $1", [std.version_id])).rows;
    expectEq("course_videos に A社の動画として登録（保存先・ハッシュ・クレジット・書き出し時間・チャプター）", video.map((v) => ({
      tenant: v.tenant_id === tenantA, path: v.storage_path === req1.output.key, sha: v.sha256, credit: v.voice_credit, secs: v.render_seconds, ch: v.chapters.length,
    })), [{ tenant: true, path: true, sha: "b".repeat(64), credit: "VOICEVOX:No.7", secs: 300, ch: req1.lesson.chapters.length }]);
    expectEq("依頼した人（A社の管理者）にメール", mails.map((m) => [m.to, m.subject.startsWith("【動画の書き出し完了】")]), [[`adminA@render.test`, true]]);
    const eventsBefore = Number(await one("select count(*)::int v from render_job_events where job_id = $1", [r1.jobId]));
    const dup = await sendCallback(okBody(req1));
    expectEq("同じ jobId の知らせの2回目 → 200・記録しない", [dup.status, dup.body.applied, Number(await one("select count(*)::int v from render_job_events where job_id = $1", [r1.jobId]))],
      [200, false, eventsBefore]);
    expectEq("重複の知らせでメールは増えない", mails.length, 1);

    // ------------------------------------------------------------ 署名・形の誤り
    console.log("\n■ 署名・形の誤り");
    const forged = await sendCallback(okBody(req1), signBody("{}", CALLBACK_SECRET));
    expectEq("署名が本文と合わない → 401", forged.status, 401);
    const wrongKey = await sendCallback(okBody(req1), signBody(JSON.stringify(okBody(req1)), "wrong-secret-0123456789"));
    expectEq("別の鍵の署名 → 401", wrongKey.status, 401);
    expectEq("知らない jobId → 404", (await sendCallback({ jobId: "99999999-2222-4333-8444-555555555555", status: "failed", error: "x" })).status, 404);
    expectEq("形が違う本文 → 400", (await sendCallback({ jobId: r1.jobId, status: "done" })).status, 400);

    // ------------------------------------------------------------ 同時に1本まで
    console.log("\n■ 同時に1本まで・時間切れ");
    mode = "hold";
    const r2job = await start(A, std.version_id);
    expectEq("知らせを待っている依頼は「書き出し中」", r2job.ok ? await statusOf(r2job.jobId) : r2job.error, "rendering");
    const busy = await start(A, std2.version_id);
    expectEq("同じ会社の2本目 → 断る", busy.ok ? "ok" : busy.error, "書き出し中の動画があります。終わってから依頼してください（同時に書き出せるのは1本まで）");
    const otherCo = await start(B, std2.version_id);
    expectEq("別の会社（B社）は依頼できる", otherCo.ok, true);
    // 保留していた A社の依頼を失敗で閉じる
    const heldA = held.find((h) => h.tenantId === tenantA)!;
    await sendCallback({ jobId: heldA.jobId, status: "failed", error: "書き出し中にメモリが足りなくなりました" });
    expectEq("失敗の知らせ → 「失敗」・内容を記録", [await statusOf(heldA.jobId), await one("select error v from render_job_events where job_id = $1 order by id desc limit 1", [heldA.jobId])],
      ["failed", "書き出し中にメモリが足りなくなりました"]);
    expectEq("失敗のときもメール（件名が失敗）", mails.at(-1)?.subject.startsWith("【動画の書き出しの失敗】"), true);
    // B社の保留分：2時間より前の依頼が残っていたら、次の依頼で時間切れにする（古い依頼を所有者で作る）
    const heldB = held.find((h) => h.tenantId === tenantB)!;
    await sendCallback({ jobId: heldB.jobId, status: "failed", error: "テストで閉じる" });
    const oldJob = await one(`insert into render_jobs (partner_id, tenant_id, course_version_id, content_hash, voice, output_key, created_at)
      values ($1, $2, $3, $4, 'v', 'videos/test/old.mp4', now() - interval '3 hours') returning id v`, [partner, tenantB, std2.version_id, HASH]);
    await db.query("insert into render_job_events (job_id, partner_id, tenant_id, status) values ($1, $2, $3, 'rendering')", [oldJob, partner, tenantB]);
    mode = "succeed";
    const afterTimeout = await start(B, std2.version_id);
    await pending;
    expectEq("知らせが来ないまま2時間を過ぎた依頼 → 時間切れの失敗にして、新しい依頼を受ける",
      [await statusOf(oldJob), afterTimeout.ok], ["failed", true]);

    // ------------------------------------------------------------ サーバー側の失敗
    console.log("\n■ サーバーが受け付けない・R2 に動画がない");
    mode = "refuse";
    const refused = await start(A, std.version_id);
    expectEq("サーバーが 503 → すぐ「失敗」（内容つき）", refused.ok ? [refused.status, refused.error, await statusOf(refused.jobId)] : refused.error,
      ["failed", "書き出し用のサーバーが依頼を受け付けませんでした（HTTP 503）", "failed"]);
    mode = "hold";
    const noFile = await start(A, std.version_id);
    const heldNoFile = held.at(-1)!;
    const res = await sendCallback(okBody(heldNoFile));
    expectEq("完了と知らせてきても R2 に動画がない → 「失敗」として記録", [res.status, noFile.ok ? await statusOf(noFile.jobId) : null], [200, "failed"]);
    mode = "succeed";

    // ------------------------------------------------------------ サーバーが混んでいる（429）
    console.log("\n■ サーバーが混んでいる（429）：順番待ち → 自動で依頼し直す");
    mode = "busy";
    const sentBefore = received.length;
    const busy1 = await start(A, std.version_id);
    const busyId = busy1.ok ? busy1.jobId : "";
    const listA = async () => as(A, async () => (await db.query<{ job_id: string; status: string; attempt: number | null; retry_at: Date | null }>(
      "select * from app.render_jobs_list($1)", [std.version_id])).rows.find((r) => r.job_id === busyId), false);
    expectEq("429 → 失敗にせず「待ち」・順番待ち1回目（次の時刻つき）", busy1.ok ? [busy1.status, await statusOf(busyId), (await listA())?.attempt, (await listA())?.retry_at !== null] : busy1.error,
      ["queued", "queued", 1, true]);
    expectEq("順番待ちのあいだも、同じ会社の2本目は断る", await start(A, std.version_id).then((r) => (r.ok ? "ok" : r.error)),
      "書き出し中の動画があります。終わってから依頼してください（同時に書き出せるのは1本まで）");
    const rA = await retry();
    expectEq("時刻を過ぎたら依頼し直す。まだ混んでいれば順番待ち2回目", [rA, (await listA())?.attempt, received.length - sentBefore], [{ retried: 1, accepted: 0, deferred: 1, failed: 0 }, 2, 2]);
    expectEq("依頼し直した本文は最初と同じ（同じ jobId・同じ教材の中身）",
      received.at(-1)!.jobId === busyId && canon(received.at(-1)!) === canon(received.at(-2)!), true);
    mode = "succeed";
    const rB = await retry();
    await pending;
    expectEq("空いたら受け付けられ、書き出し中 → 完了", [rB.accepted, await statusOf(busyId)], [1, "succeeded"]);
    expectEq("順番待ちは書き出しの回数・失敗に数えない（完了の1回だけ）",
      Number(await one("select count(*)::int v from render_job_events where job_id = $1 and status in ('succeeded', 'failed')", [busyId])), 1);
    // 上限：3回まで順番待ち → 4回目で失敗
    mode = "busy";
    const busy2 = await start(A, std.version_id);
    const busy2Id = busy2.ok ? busy2.jobId : "";
    await retry();
    await retry();
    const last = await retry();
    expectEq("順番待ちが上限（3回）を超えたら「失敗」（内容つき）", [last.failed, await statusOf(busy2Id),
      (await one<string>("select error v from render_job_events where job_id = $1 order by id desc limit 1", [busy2Id])).startsWith("書き出し用のサーバーが混み合っていて、3回")],
      [1, "failed", true]);
    // 取り出した依頼は、lease のあいだ二重に取り出さない
    const busy3 = await start(A, std.version_id);
    const busy3Id = busy3.ok ? busy3.jobId : "";
    const claim1 = await store(null).claimDue(5, 120);
    const claim2 = await store(null).claimDue(5, 120);
    expectEq("同じ順番待ちを2回取り出さない（1回目 1件・2回目 0件）", [claim1.map((c) => c.jobId === busy3Id), claim2.length], [[true], 0]);
    await sendCallback({ jobId: busy3Id, status: "failed", error: "テストで閉じる" });
    mode = "succeed";

    // ------------------------------------------------------------ プラン・権限・版
    console.log("\n■ プラン・権限・版");
    await db.query("insert into plans (code, name) values ('no-video', '確認用（動画なし）')");
    await db.query(`insert into plan_features (plan_code, feature, enabled) values ('no-video', 'deck_generate', true), ('no-video', 'video_lesson', true)`);
    await db.query("update tenants set plan_code = 'no-video' where id = $1", [tenantB]);
    const planNo = await start(B, std.version_id);
    expectEq("プランに「動画の生成」がない → 断る（プラン名つき）", planNo.ok ? "ok" : planNo.error, "ご契約のプラン（確認用（動画なし））では、動画の生成は使えません");
    await db.query("update tenants set plan_code = 'monitor' where id = $1", [tenantB]);
    const viewer = await start(AV, std.version_id);
    expectEq("閲覧だけの管理者 → 断る", viewer.ok ? "ok" : viewer.error, "動画の書き出しを依頼する権限がありません");
    const learnerish = await start({}, std.version_id);
    expectEq("ログインなし → 断る", learnerish.ok ? "ok" : learnerish.error, "ログインが必要です");
    const draftVersion = await one(`insert into course_versions (course_id, version_no, status) values ($1, 99, 'draft') returning id v`, [std.course_id]);
    const draftReq = await start(A, draftVersion);
    expectEq("下書きの版 → 断る", draftReq.ok ? "ok" : draftReq.error, "動画にできるのは、承認済みの今の版だけです");
    const tenantCourse = await one(`insert into courses (scope, partner_id, tenant_id, slug, title) values ('tenant', $1, $2, 'b-only', 'B社の教材') returning id v`, [partner, tenantB]);
    const tenantVersion = await one(`insert into course_versions (course_id, version_no, status, approved_at) values ($1, 1, 'approved', now()) returning id v`, [tenantCourse]);
    await db.query("update courses set current_version_id = $1 where id = $2", [tenantVersion, tenantCourse]);
    const crossTenant = await start(A, tenantVersion);
    expectEq("他社（B社）の教材の版 → 断る", crossTenant.ok ? "ok" : crossTenant.error, "教材の版が見つかりません");
    const oemReq = await start(O, std2.version_id);
    await pending;
    expectEq("OEM は依頼できる（会社なし＝共通の動画）", oemReq.ok ? [await statusOf(oemReq.jobId), await one("select count(*)::int v from course_videos where course_version_id = $1 and tenant_id is null", [std2.version_id])] : oemReq.error,
      ["succeeded", 1]);

    // ------------------------------------------------------------ 見える範囲
    console.log("\n■ 他社から見えないこと（RLS）");
    const seenA = await jobsSeenBy(A);
    const seenB = await jobsSeenBy(B);
    expectEq("A社の管理者：自社の依頼だけ", seenA.length > 0 && seenA.every((j) => j.tenant_id === tenantA), true);
    expectEq("B社の管理者：A社の依頼は見えない", seenB.some((j) => j.tenant_id === tenantA), false);
    expectEq("OEM：担当する会社と自分の依頼が見える", (await jobsSeenBy(O)).some((j) => j.tenant_id === tenantA) && (await jobsSeenBy(O)).some((j) => j.tenant_id === null), true);
    expectEq("別のパートナーの OEM：0件", (await jobsSeenBy(X)).length, 0);
    expectEq("ログインなし：0件", (await jobsSeenBy({})).length, 0);
    expectEq("B社の管理者：A社の状態の記録も見えない", await as(B, async () => Number(await one("select count(*)::int v from render_job_events where tenant_id = $1", [tenantA])), false), 0);
    expectEq("会社の管理者は書き出しの使用量（企業ごと）で自社の分だけ",
      await as(A, async () => (await db.query<{ tenant_id: string }>("select * from app.render_usage_by_tenant(now() - interval '1 day', now() + interval '1 day')")).rows.every((r) => r.tenant_id === tenantA), false), true);
    const usage = await as(O, async () => (await db.query<{ tenant_id: string | null; renders: number; failed_renders: number; render_seconds: string }>(
      "select * from app.render_usage_by_tenant(now() - interval '1 day', now() + interval '1 day') order by tenant_id nulls last")).rows, false);
    const uA = usage.find((u) => u.tenant_id === tenantA)!;
    expectEq("OEM：A社の書き出しの回数・失敗・時間（完了の分だけ。順番待ちは数えない）", [uA.renders, uA.failed_renders, Number(uA.render_seconds)], [2, 5, 600]);

    // ------------------------------------------------------------ 追記のみ・直接の書き込み
    console.log("\n■ 追記のみ");
    expectEq("所有者でも依頼の行は変えられない", await errorOf(() => db.query("update render_jobs set voice = 'x' where id = $1", [r1.jobId])), "render_jobs is append-only (UPDATE is not allowed)");
    expectEq("所有者でも状態の記録は消せない", await errorOf(() => db.query("delete from render_job_events where job_id = $1", [r1.jobId])), "render_job_events is append-only (DELETE is not allowed)");
    expectEq("管理者は依頼の表に直接書けない", (await errorOf(() => as(A, () => db.query(
      "insert into render_jobs (partner_id, tenant_id, course_version_id, content_hash, voice, output_key) values ($1, $2, $3, $4, 'v', 'videos/x/y.mp4')",
      [partner, tenantA, std.version_id, HASH])))).includes("permission denied"), true);
    expectEq("管理者は完了の関数を呼べても、終わった依頼は変わらない", await as(A, async () =>
      (await db.query<{ applied: boolean }>("select applied from app.render_job_finish($1, 'failed', null, null, null, null, 'x', null, null)", [r1.jobId])).rows[0].applied), false);

    // ------------------------------------------------------------ 内容が古い
    console.log("\n■ 新しい版を承認したら、古い版の動画は「内容が古い」");
    const staleOf = async () => as(A, async () => (await db.query<{ stale: boolean }>(
      `select coalesce(c.current_version_id <> v.course_version_id, false) as stale
         from course_videos v left join course_versions cv on cv.id = v.course_version_id left join courses c on c.id = cv.course_id
        where v.course_version_id = $1 and v.tenant_id = $2`, [std.version_id, tenantA])).rows[0]?.stale, false);
    expectEq("今の版の動画 → 古くない", await staleOf(), false);
    const newVersion = await one(`insert into course_versions (course_id, version_no, status, approved_at) values ($1, 50, 'approved', now()) returning id v`, [std.course_id]);
    await db.query("update course_versions set status = 'retired' where id = $1", [std.version_id]);
    await db.query("update courses set current_version_id = $1 where id = $2", [newVersion, std.course_id]);
    expectEq("新しい版の承認後 → 古い版の動画は「内容が古い」", await staleOf(), true);
    const oldReq = await start(A, std.version_id);
    expectEq("古い版からは動画を作れない（今の版だけ）", oldReq.ok ? "ok" : oldReq.error, "動画にできるのは、承認済みの今の版だけです");
  } finally {
    worker.close();
    app.close();
  }

  console.log(failures === 0 ? "\nすべて成功" : `\n${failures} 件失敗`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
