/**
 * Claude API の使用量の記録と集計の自動テスト（Claude API は呼ばない。模擬の応答だけで確かめる）。
 *
 *   npm run test:ai-usage
 *
 * 1. 料金の見込みの計算（単価・キャッシュ・Haiku の長い入力の単価・単価のないモデル・設定での上書き）
 * 2. 教材の生成・自社規定の差し込み・社内規定の読み取りを、模擬の Claude API で動かし、
 *    呼び出しごとの記録（作り直し・代替モデル・断られた・失敗）が正しく作られること
 * 3. 組み込みの Postgres（PGlite）で、記録の保存・追記のみ・RLS・企業ごとの集計と内訳・月の生成回数との関係
 * 4. 期間（今月・先月・任意の期間）と CSV
 * 1つでも失敗すると終了コード 1。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type Anthropic from "@anthropic-ai/sdk";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

// 本物の API キーは読まない。万一、模擬でない呼び出しが起きても外へ出ないよう、つながらない宛先にする
process.env.ANTHROPIC_API_KEY = "test-dummy-key-never-used";
process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
process.env.ANTHROPIC_MODEL = "claude-opus-5-5";
process.env.AI_MAX_ATTEMPTS = "3";
process.env.AI_TRANSCRIBE_MODEL = "claude-haiku-5-5";
delete process.env.AI_PRICING_JSON;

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
function expectNear(label: string, actual: number, expected: number, eps = 1e-6) {
  if (Math.abs(actual - expected) <= eps) ok(`${label}（${actual}）`);
  else ng(label, `期待 ${expected} / 実際 ${actual}`);
}

// ---------------------------------------------------------------- 模擬の Claude API
type Usage = {
  type?: string;
  model?: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number } | null;
};
type Mock = { model: string; stop_reason: string; text: string; usage: Usage & { iterations?: Usage[] | null } } | { error: number };

function mockClient(responses: Mock[]) {
  const requests: { model: string }[] = [];
  let i = 0;
  const client = {
    beta: {
      messages: {
        stream(params: { model: string }) {
          requests.push({ model: params.model });
          const r = responses[i++];
          if (!r) throw new Error("模擬の応答が足りません");
          return {
            on(ev: string, cb: (t: string) => void) {
              if (ev === "text" && !("error" in r)) cb(r.text);
              return this;
            },
            async finalMessage() {
              if ("error" in r) throw Object.assign(new Error("mock api error"), { status: r.error });
              return {
                id: `msg_mock_${i}`, type: "message", role: "assistant", model: r.model, stop_reason: r.stop_reason,
                content: [{ type: "text", text: r.text }],
                usage: { cache_creation: null, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, iterations: null, ...r.usage },
              };
            },
          };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, requests, used: () => i };
}

const ADDITION = {
  slides: [{
    section: "company_rule", layout: "bullets", title: "当社のパスワードのルール", bullets: ["12文字以上にする", "使い回さない", "定期的に見直す"],
    emphasis: ["12文字以上"], public_sources: [], from_instruction: true, policy_rules: [],
    narration: "当社では、パスワードを12文字以上にすることを決めています。ほかのサービスと同じパスワードを使い回さず、気になることがあればすぐに情報システムの担当者へ相談してください。",
  }],
  quiz: [{
    category: "password", question: "当社のパスワードの長さの決まりはどれですか。", options: ["8文字以上", "12文字以上", "決まりはない", "4文字以上"],
    answer_index: 1, explanation: "当社では12文字以上と決めています。", option_explanations: ["短すぎます", "正解です", "決まりがあります", "短すぎます"],
  }],
};

const slide = (section: string, title: string) => ({
  section, layout: "bullets", title, bullets: ["一つ目", "二つ目"], emphasis: [], sources: [],
  narration: "テスト用の説明です。受講者に向けて、内容をわかりやすく話します。",
});
const BASE_DECK = {
  keyword: "パスワード", title: "パスワードの基本", description: "テスト", estimated_minutes: 5,
  slides: [slide("intro", "はじめに"), slide("rule", "ルール1"), slide("rule", "ルール2"), slide("summary", "まとめ")],
  quiz: [],
};

async function main() {
  const { costUsd, priceFor, priceTable, usdJpy, DEFAULT_PRICES } = await import("@/lib/ai/pricing");
  const { callFromMessage, recordParams } = await import("@/lib/ai/usage");
  const { customizeDeck, generateDeck } = await import("@/lib/ai/generate");
  const { extractPolicy } = await import("@/lib/ai/policy-extract");
  const { resolvePeriod, usageCsv, csvCell, toJpy } = await import("@/lib/usage-report");
  type ApiCallRecord = import("@/lib/ai/usage").ApiCallRecord;

  // ============================================================== 1. 料金
  console.log("\n■ 料金の見込みの計算");
  const t = (model: string, o: Partial<{ input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number }>) => ({
    model, input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, ...o,
  });
  expectNear("Opus 5.5：入力100万 = $4", costUsd(t("claude-opus-5-5", { input: 1_000_000 }))!, 4);
  expectNear("Opus 5.5：出力100万 = $20", costUsd(t("claude-opus-5-5", { output: 1_000_000 }))!, 20);
  expectNear("Opus 5.5：キャッシュ読み100万 = $0.20・5分書き込み100万 = $5・1時間書き込み100万 = $8",
    costUsd(t("claude-opus-5-5", { cacheRead: 1_000_000, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000 }))!, 0.2 + 5 + 8);
  expectNear("Haiku 5.5：入力10万（境目ちょうど）は通常の単価 $0.01", costUsd(t("claude-haiku-5-5", { input: 100_000 }))!, 0.01);
  expectNear("Haiku 5.5：入力10万1（キャッシュ読み込みを含めて10万超え）は高い単価",
    costUsd(t("claude-haiku-5-5", { input: 100_000, cacheRead: 1, output: 1_000_000 }))!, (100_000 * 0.5 + 0.05 + 1_000_000 * 2.5) / 1e6);
  expectEq("日付つきのモデル名も同じ単価", priceFor("claude-opus-5-5-20261101") === DEFAULT_PRICES["claude-opus-5-5"], true);
  expectEq("単価のないモデルは null", costUsd(t("claude-unknown-9", { input: 1000 })), null);
  const over = priceTable({ AI_PRICING_JSON: JSON.stringify({ "claude-opus-5-5": { input: 1, output: 2, cacheWrite5m: 3, cacheWrite1h: 4, cacheRead: 5 }, broken: { input: -1 } }) });
  expectNear("AI_PRICING_JSON で単価を上書きできる", costUsd(t("claude-opus-5-5", { input: 1_000_000 }), over)!, 1);
  expectEq("形の正しくない上書きは使わない", "broken" in over, false);
  expectEq("為替の設定（AI_USD_JPY）と既定値", [usdJpy({ AI_USD_JPY: "152.5" }), usdJpy({}), usdJpy({ AI_USD_JPY: "-3" })], [152.5, 150, 150]);

  // ============================================================== 2. 模擬の呼び出しでの記録
  console.log("\n■ 教材の生成（模擬）：形式が合わない → 代替モデルが作ったが断られた → 通信の失敗");
  const genCalls: ApiCallRecord[] = [];
  const g = mockClient([
    { model: "claude-opus-5-5", stop_reason: "end_turn", text: "これは JSON ではありません",
      usage: { input_tokens: 1000, output_tokens: 2000, cache_creation_input_tokens: 3000, cache_creation: { ephemeral_5m_input_tokens: 3000, ephemeral_1h_input_tokens: 0 } } },
    { model: "claude-opus-5", stop_reason: "refusal", text: "",
      usage: { input_tokens: 10, output_tokens: 20, iterations: [
        { type: "message", model: "claude-opus-5-5", input_tokens: 1200, output_tokens: 30, cache_read_input_tokens: 3000 },
        { type: "fallback_message", model: "claude-opus-5", input_tokens: 4200, output_tokens: 500 },
      ] } },
  ]);
  const out1 = await generateDeck({ keyword: "パスワード" }, () => {}, undefined, { client: g.client, onCall: (c) => genCalls.push(c) });
  expectEq("結果は失敗（断られた）", out1.status, "failed");
  expectEq("Claude API の呼び出しは2回・記録も2件", [g.used(), genCalls.length], [2, 2]);
  expectEq("1回目：形式が合わない・回数1・代替なし",
    [genCalls[0]?.status, genCalls[0]?.attempt, genCalls[0]?.fallbackCount, genCalls[0]?.inputTokens, genCalls[0]?.outputTokens, genCalls[0]?.cacheWriteTokens],
    ["invalid_output", 1, 0, 1000, 2000, 3000]);
  expectNear("1回目の料金（入力1000・出力2000・5分書き込み3000）", genCalls[0]?.costUsd ?? -1, (1000 * 4 + 2000 * 20 + 3000 * 5) / 1e6);
  expectEq("2回目：断られた・回数2・代替1・作ったモデルは代替モデル・試行ごとの合計",
    [genCalls[1]?.status, genCalls[1]?.attempt, genCalls[1]?.fallbackCount, genCalls[1]?.model, genCalls[1]?.requestedModel,
      genCalls[1]?.inputTokens, genCalls[1]?.outputTokens, genCalls[1]?.cacheReadTokens, genCalls[1]?.errorCode],
    ["refused", 2, 1, "claude-opus-5", "claude-opus-5-5", 5400, 530, 3000, "refusal"]);
  expectNear("2回目の料金は試行ごとのモデルの単価で計算", genCalls[1]?.costUsd ?? -1,
    (1200 * 4 + 30 * 20 + 3000 * 0.2) / 1e6 + (4200 * 5 + 500 * 25) / 1e6);

  const failCalls: ApiCallRecord[] = [];
  const f = mockClient([{ error: 529 }]);
  const out2 = await generateDeck({ keyword: "パスワード" }, () => {}, undefined, { client: f.client, onCall: (c) => failCalls.push(c) });
  expectEq("通信の失敗も1件記録（トークン0・料金0・種類 http_529）",
    [out2.status, failCalls.length, failCalls[0]?.status, failCalls[0]?.errorCode, failCalls[0]?.inputTokens, failCalls[0]?.costUsd],
    ["failed", 1, "failed", "http_529", 0, 0]);

  console.log("\n■ 自社規定の差し込み（模擬）：形式が合わない → 成功");
  const cusCalls: ApiCallRecord[] = [];
  const c = mockClient([
    { model: "claude-opus-5-5", stop_reason: "end_turn", text: JSON.stringify({ slides: [], quiz: [] }), usage: { input_tokens: 800, output_tokens: 100 } },
    { model: "claude-opus-5-5", stop_reason: "end_turn", text: JSON.stringify(ADDITION), usage: { input_tokens: 900, output_tokens: 600, cache_read_input_tokens: 2000 } },
  ]);
  const out3 = await customizeDeck(
    { base: BASE_DECK as never, instruction: "パスワードは12文字以上" }, () => {}, undefined, { client: c.client, onCall: (x) => cusCalls.push(x) },
  );
  expectEq("結果は成功・記録2件（形式が合わない・成功）", [out3.status, cusCalls.map((x) => x.status)], ["succeeded", ["invalid_output", "succeeded"]]);
  expectEq("記録のトークン数の合計 = 生成の結果のトークン数（キャッシュを含む入力・出力）",
    [cusCalls.reduce((a, x) => a + x.inputTokens + x.cacheReadTokens + x.cacheWriteTokens, 0), cusCalls.reduce((a, x) => a + x.outputTokens, 0)],
    [out3.inputTokens, out3.outputTokens]);

  console.log("\n■ 社内規定の読み取り（模擬）：抽出と書き起こしの2回");
  const polCalls: { kind: string; call: ApiCallRecord }[] = [];
  const p = mockClient([
    { model: "claude-opus-5-5", stop_reason: "end_turn", text: JSON.stringify({ is_policy: true, title: "規定", rules: [] }), usage: { input_tokens: 5000, output_tokens: 300 } },
    { model: "claude-haiku-5-5", stop_reason: "end_turn", text: "本文", usage: { input_tokens: 150_000, output_tokens: 8000 } },
  ]);
  await extractPolicy(Buffer.from("%PDF-1.4 test"), undefined, { client: p.client, onCall: (kind, call) => polCalls.push({ kind, call }) });
  expectEq("2件（extract は Opus、transcribe は Haiku）", polCalls.map((x) => [x.kind, x.call.model, x.call.status]),
    [["extract", "claude-opus-5-5", "succeeded"], ["transcribe", "claude-haiku-5-5", "succeeded"]]);
  expectNear("書き起こしは入力10万超えなので Haiku の高い単価", polCalls[1]?.call.costUsd ?? -1, (150_000 * 0.5 + 8000 * 2.5) / 1e6);
  expectEq("送ったモデルは設定どおり（模擬の呼び出しだけ）", p.requests.map((r) => r.model), ["claude-opus-5-5", "claude-haiku-5-5"]);

  // 単価のないモデル
  const unk = callFromMessage({ model: "claude-unknown-9", usage: { input_tokens: 1000, output_tokens: 1000 } },
    { attempt: 1, requestedModel: "claude-unknown-9", status: "succeeded", durationMs: 5 });
  expectEq("単価のないモデルは料金0・priced=false", [unk.costUsd, unk.priced], [0, false]);

  // ============================================================== 3. DB
  console.log("\n■ DB：記録・追記のみ・RLS・集計");
  const db = new PGlite();
  await migrate(drizzle(db), { migrationsFolder: join(root, "db", "migrations") });
  await db.exec(readFileSync(join(root, "db", "seed.sql"), "utf8"));
  const one = async <T = string>(q: string, params: unknown[] = []) => (await db.query<{ v: T }>(q, params)).rows[0]?.v as T;
  const partner = await one("select id v from partners where slug = 'demo'");
  const tenantA = await one("select id v from tenants where slug = 'smart-flow'");
  const tenantB = await one("select id v from tenants where slug = 'chiyoda'");
  const other = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('other-p', '別のパートナー', '別', true) returning id v");
  const users = {
    adminA: "00000000-0000-4000-8000-0000000000a1",
    viewerA: "00000000-0000-4000-8000-0000000000a2",
    oem: "00000000-0000-4000-8000-0000000000a3",
    otherOem: "00000000-0000-4000-8000-0000000000a4",
  };
  for (const [name, id] of Object.entries(users)) {
    await db.query("insert into auth.users (id, name, email) values ($1, $2, $3)", [id, name, `${name}@usage.test`]);
  }
  const mem = (user: string, scope: string, pid: string, tid: string | null, role: string) =>
    db.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')", [user, scope, pid, tid, role]);
  await mem(users.adminA, "tenant", partner, tenantA, "tenant_admin");
  await mem(users.viewerA, "tenant", partner, tenantA, "tenant_viewer");
  await mem(users.oem, "partner", partner, null, "partner_owner");
  await mem(users.otherOem, "partner", other, null, "partner_owner");

  type Ctx = { userId: string; partnerId?: string; tenantId?: string };
  const A: Ctx = { userId: users.adminA, tenantId: tenantA };
  const V: Ctx = { userId: users.viewerA, tenantId: tenantA };
  const O: Ctx = { userId: users.oem, partnerId: partner };
  const X: Ctx = { userId: users.otherOem, partnerId: other };
  async function as<T>(ctx: Ctx, fn: () => Promise<T>, commit = false): Promise<T> {
    await db.exec("begin; set local role app_user;");
    try {
      await db.query(
        `select set_config('app.user_id', $1, true), set_config('app.partner_id', $2, true),
                set_config('app.tenant_id', $3, true), set_config('app.member_id', '', true)`,
        [ctx.userId, ctx.partnerId ?? "", ctx.tenantId ?? ""]);
      const r = await fn();
      await db.exec(commit ? "commit" : "rollback");
      return r;
    } catch (e) {
      await db.exec("rollback");
      throw e;
    }
  }
  const fails = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      ng(`${label}（通ってしまった）`);
    } catch {
      ok(label);
    }
  };
  const record = (feature: string, gen: string | null, call: ApiCallRecord) =>
    db.query("select app.record_ai_call($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) v", [feature, gen, ...recordParams(call)]);

  const monthBefore = Number(await one("select app.ai_generations_this_month($1, $2) v", [partner, tenantA]));
  // A社の管理者：教材の生成1回（作り直しで2回の呼び出し）と、自社規定の差し込み1回（2回）、社内規定の読み取り（2回）
  const genA = await as(A, async () => {
    const id = await one("select app.start_ai_generation('テスト', 'claude-opus-5-5', 100, 5, 10, 'deck_generate') v");
    for (const x of genCalls) await record("deck_generate", id, x);
    await db.query("select app.finish_ai_generation($1, 'failed', 'claude-opus-5', 2, 1, 1, 1, null)", [id]);
    return id;
  }, true);
  const genA2 = await as(A, async () => {
    const id = await one("select app.start_ai_generation('差し込み', 'claude-opus-5-5', 100, 5, 10, 'deck_customize') v");
    for (const x of cusCalls) await record("deck_customize", id, x);
    await db.query("select app.finish_ai_generation($1, 'succeeded', 'claude-opus-5-5', 2, 1, 1, 1, null)", [id]);
    return id;
  }, true);
  await as(A, async () => {
    for (const x of polCalls) await record(x.kind === "extract" ? "policy_extract" : "policy_transcribe", null, x.call);
  }, true);
  // OEM（運営）：会社なしで1回
  await as(O, async () => { await record("deck_generate", null, failCalls[0]); }, true);
  // 別のパートナー：1回（demo のパートナーの集計に入らないこと）
  await as(X, async () => { await record("deck_generate", null, cusCalls[1]); }, true);

  const aCalls = [...genCalls, ...cusCalls, ...polCalls.map((x) => x.call)];
  expectEq("記録の件数（A社6・運営1・別のパートナー1）", [
    Number(await one("select count(*)::int v from ai_api_calls where tenant_id = $1", [tenantA])),
    Number(await one("select count(*)::int v from ai_api_calls where tenant_id is null and partner_id = $1", [partner])),
    Number(await one("select count(*)::int v from ai_api_calls where partner_id = $1", [other])),
  ], [6, 1, 1]);
  expectEq("会社・操作した人は DB がログイン中の文脈から決める",
    await one("select json_agg(distinct jsonb_build_object('p', partner_id = $2, 'u', user_id = $3)) v from ai_api_calls where tenant_id = $1", [tenantA, partner, users.adminA]),
    [{ p: true, u: true }]);

  const monthAfter = Number(await one("select app.ai_generations_this_month($1, $2) v", [partner, tenantA]));
  expectEq("月の生成回数：作り直しで呼び出しが4回でも、成功した生成1回だけ増える（失敗は数えない・規定の読み取りは数えない）", monthAfter - monthBefore, 1);
  expectEq("呼び出しの記録は生成の記録とつながる", Number(await one(
    "select count(distinct generation_id)::int v from ai_api_calls where generation_id in ($1, $2)", [genA, genA2])), 2);

  console.log("\n■ 追記のみ・書き込みの制限");
  await fails("app_user は直接 insert できない", () => as(A, () => db.query(
    "insert into ai_api_calls (partner_id, tenant_id, feature, requested_model, model, status) values ($1, $2, 'deck_generate', 'm', 'm', 'succeeded')", [partner, tenantA])));
  await fails("app_user は update できない", () => as(O, () => db.query("update ai_api_calls set cost_usd = 0")));
  await fails("所有者でも update はできない（追記のみ）", () => db.query("update ai_api_calls set cost_usd = 0"));
  await fails("所有者でも delete はできない（追記のみ）", () => db.query("delete from ai_api_calls"));
  await fails("閲覧のみの利用者は記録できない", () => as(V, () => record("deck_generate", null, genCalls[0])));
  await fails("ログインしていなければ記録できない", () => as({ userId: "" }, () => record("deck_generate", null, genCalls[0])));
  await fails("アプリから標準教材（運営の作業）の種類は記録できない", () => as(O, () => record("standard_deck", null, genCalls[0])));
  await fails("ほかの会社の生成の記録にはつなげない", () => as({ userId: users.oem, partnerId: partner }, () => record("deck_generate", genA, genCalls[0])));

  console.log("\n■ RLS：見える範囲");
  expectEq("A社の管理者には1行も見えない（料金は出さない）", await as(A, async () => [
    Number(await one("select count(*)::int v from ai_api_calls")),
    (await db.query("select * from app.ai_usage_by_tenant(now() - interval '1 day', now() + interval '1 day')")).rows.length,
  ]), [0, 0]);
  expectEq("別のパートナーの OEM には自分の分だけ（運営1行・1回）", await as(X, async () => {
    const rows = (await db.query<{ tenant_id: string | null; calls: number }>(
      "select tenant_id, calls from app.ai_usage_by_tenant(now() - interval '1 day', now() + interval '1 day')")).rows;
    return [Number(await one("select count(*)::int v from ai_api_calls")), rows.map((r) => [r.tenant_id, r.calls])];
  }), [1, [[null, 1]]]);

  console.log("\n■ 集計：企業ごと・内訳");
  type Row = { tenant_id: string | null; tenant_name: string | null; generations: number; calls: number; failed_calls: number; retries: number;
    fallbacks: number; input_tokens: string; output_tokens: string; cache_read_tokens: string; cache_write_tokens: string; cost_usd: string };
  const rows = await as(O, async () => (await db.query<Row>(
    "select * from app.ai_usage_by_tenant(now() - interval '1 day', now() + interval '1 day')")).rows);
  const tenantsOfPartner = Number(await one("select count(*)::int v from tenants where partner_id = $1 and status <> 'deleted'", [partner]));
  expectEq("パートナーの全社（0件の会社も）＋運営1行", rows.length, tenantsOfPartner + 1);
  const rA = rows.find((r) => r.tenant_id === tenantA)!;
  const sum = (f: (x: ApiCallRecord) => number, list: ApiCallRecord[]) => list.reduce((a, x) => a + f(x), 0);
  expectEq("A社：生成2回・呼び出し6回・失敗1（断られた）・作り直し2・代替1", [rA.generations, rA.calls, rA.failed_calls, rA.retries, rA.fallbacks], [2, 6, 1, 2, 1]);
  expectEq("A社：トークン数が記録の合計と一致", [rA.input_tokens, rA.output_tokens, rA.cache_read_tokens, rA.cache_write_tokens].map(Number),
    [sum((x) => x.inputTokens, aCalls), sum((x) => x.outputTokens, aCalls), sum((x) => x.cacheReadTokens, aCalls), sum((x) => x.cacheWriteTokens, aCalls)]);
  expectNear("A社：料金の見込みが記録の合計と一致", Number(rA.cost_usd), sum((x) => x.costUsd, aCalls));
  const rB = rows.find((r) => r.tenant_id === tenantB)!;
  expectEq("使っていない B社も0で出る", [rB?.calls, Number(rB?.cost_usd)], [0, 0]);
  const rOps = rows.find((r) => r.tenant_id === null)!;
  expectEq("運営の行（会社なし）：1回・失敗1", [rOps?.tenant_name, rOps?.calls, rOps?.failed_calls], [null, 1, 1]);
  const empty = await as(O, async () => (await db.query<Row>(
    "select * from app.ai_usage_by_tenant('2001-01-01', '2001-02-01')")).rows);
  expectEq("使用0件の期間でも全社と運営が0で出る", [empty.length, empty.every((r) => r.calls === 0 && Number(r.cost_usd) === 0)], [tenantsOfPartner + 1, true]);

  type B = { dimension: string; key: string; calls: number; cost_usd: string; input_tokens: string };
  const bd = await as(O, async () => (await db.query<B>(
    "select * from app.ai_usage_breakdown($1, now() - interval '1 day', now() + interval '1 day')", [tenantA])).rows);
  const by = (d: string) => Object.fromEntries(bd.filter((x) => x.dimension === d).map((x) => [x.key, x.calls]));
  expectEq("機能別", by("feature"), { deck_customize: 2, deck_generate: 2, policy_extract: 1, policy_transcribe: 1 });
  expectEq("モデル別（実際に作ったモデル）", by("model"), { "claude-haiku-5-5": 1, "claude-opus-5": 1, "claude-opus-5-5": 4 });
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  expectEq("日別（日本時間）", by("day"), { [today]: 6 });
  for (const d of ["feature", "model", "day"]) {
    expectNear(`${d} の料金の合計 = 企業の行の料金`, bd.filter((x) => x.dimension === d).reduce((a, x) => a + Number(x.cost_usd), 0), Number(rA.cost_usd));
  }
  expectEq("ほかのパートナーの会社の内訳は見えない", await as(X, async () =>
    (await db.query("select * from app.ai_usage_breakdown($1, now() - interval '1 day', now() + interval '1 day')", [tenantA])).rows.length), 0);
  await db.close();

  // ============================================================== 4. 期間と CSV
  console.log("\n■ 期間と CSV");
  const now = new Date("2026-01-15T16:30:00Z"); // 日本時間 1月16日 1:30
  const th = resolvePeriod({}, now);
  expectEq("今月（日本時間）", [th.kind, th.fromDate, th.toDate, th.from.toISOString(), th.to.toISOString()],
    ["this", "2026-01-01", "2026-01-16", "2025-12-31T15:00:00.000Z", "2026-01-31T15:00:00.000Z"]);
  const la = resolvePeriod({ period: "last" }, now);
  expectEq("先月（年をまたぐ）", [la.fromDate, la.toDate, la.from.toISOString(), la.to.toISOString()],
    ["2025-12-01", "2025-12-31", "2025-11-30T15:00:00.000Z", "2025-12-31T15:00:00.000Z"]);
  const cu = resolvePeriod({ period: "custom", from: "2025-12-20", to: "2026-01-05" }, now);
  expectEq("任意の期間（終わりの日を含む）", [cu.kind, cu.from.toISOString(), cu.to.toISOString()],
    ["custom", "2025-12-19T15:00:00.000Z", "2026-01-05T15:00:00.000Z"]);
  expectEq("正しくない期間は今月", [
    resolvePeriod({ period: "custom", from: "2026-02-30", to: "2026-03-01" }, now).kind,
    resolvePeriod({ period: "custom", from: "2026-03-01", to: "2026-01-01" }, now).kind,
    resolvePeriod({ period: "custom", from: "2020-01-01", to: "2026-01-01" }, now).kind,
  ], ["this", "this", "this"]);
  expectEq("CSV：カンマ・引用符・式に見える文字", [csvCell('a,"b"'), csvCell("=1+1"), csvCell(-5), csvCell(null)], ['"a,""b"""', "'=1+1", "-5", ""]);
  const csv = usageCsv(cu, 150, [{ tenantName: "運営", tenantSlug: null, generations: 1, calls: 2, failedCalls: 0, retries: 1, fallbacks: 0,
    inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1.234567 }]);
  const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
  expectEq("CSV：見出し＋1行・BOM つき・円は為替で計算", [csv.startsWith("﻿"), lines.length, lines[1]],
    [true, 2, `2025-12-20,2026-01-05,運営,,1,2,0,1,0,10,20,0,0,1.234567,${toJpy(1.234567, 150)}`]);

  console.log(failures ? `\n失敗 ${failures} 件` : "\nすべて成功");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
