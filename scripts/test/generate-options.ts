/**
 * 教材の長さ・問題数・対象の設定の確認（Claude API は呼ばない。模擬の生成だけ）：npm run test:generate-options
 * - 設定が AI への指示（<deck_settings>）と出力の形の説明に入る。出力の形が Claude API の構造化出力の制限に合う（文法が大きすぎない）
 * - 数が合わないときは作り直さずに（呼び出しは1回のまま）、削る・予備の問題で足す・スライドを分けて合わせる
 * - 送られてきた設定の読み取りと、見込み（API の料金・動画の書き出し時間）の計算
 * 画面の表示は scripts/test/generate-settings-ui.ts（react-server の条件なしで動かす）
 */
import type Anthropic from "@anthropic-ai/sdk";

// 本物の API キーは読まない。万一、模擬でない呼び出しが起きても外へ出ないよう、つながらない宛先にする
process.env.ANTHROPIC_API_KEY = "test-dummy-key-never-used";
process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
process.env.ANTHROPIC_MODEL = "claude-opus-5-5";
process.env.AI_MAX_ATTEMPTS = "3";
delete process.env.AI_FALLBACK_MODELS;

let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};

// ---------------------------------------------------------------- 模擬の教材
type Sec = "intro" | "incident" | "risk" | "rule" | "company_rule" | "summary";
const SENT = "これはテスト用のナレーションの一文で、受講者に向けて内容をわかりやすく丁寧に話します。";
const slide = (section: Sec, i: number, o: { bullets?: number; sentences?: number } = {}) => ({
  section,
  layout: "bullets",
  title: `スライド${i}の題名`,
  bullets: Array.from({ length: o.bullets ?? 2 }, (_, k) => `要点その${k + 1}です`),
  emphasis: [],
  narration: SENT.repeat(o.sentences ?? 3),
  public_sources: section === "rule" ? ["ipa_6rules"] : [],
  from_instruction: false,
  policy_rules: [],
});
const question = (i: number, bad = false) => ({
  category: "password",
  question: `問題${i}：この場面でどうしますか。`,
  options: ["選択肢A", "選択肢B", "選択肢C", "選択肢D"],
  answer_index: i % 4,
  explanation: "正解の理由です。",
  // bad：選択肢ごとの解説の数が合わない（形式に合わない問題）
  option_explanations: bad ? ["一つだけ"] : ["解説A", "解説B", "解説C", "解説D"],
});
const sections = (counts: Partial<Record<Sec, number>>): Sec[] =>
  (["intro", "incident", "risk", "rule", "company_rule", "summary"] as Sec[]).flatMap((k) => Array(counts[k] ?? 0).fill(k));
// AI は配列で返す（構造化出力の形）
const keyed = (_prefix: string, items: unknown[]) => items;
const output = (secs: Sec[], quiz: unknown[], spare: unknown[] = [question(91), question(92)]) =>
  JSON.stringify({
    title: "テスト教材",
    description: "テスト用の教材です",
    estimated_minutes: 10,
    slides: keyed("s", secs.map((s, i) => slide(s, i + 1))),
    quiz: keyed("q", quiz),
    spare_quiz: keyed("x", spare),
  });

// ---------------------------------------------------------------- 模擬の Claude API（送った内容をそのまま残す）
type Sent = { system: { text: string }[]; messages: { content: string }[]; output_config: { format: { schema: Record<string, unknown> } } };
function mockClient(texts: string[]) {
  const sent: Sent[] = [];
  let i = 0;
  const client = {
    beta: {
      messages: {
        stream(params: Sent & { model: string }) {
          sent.push(JSON.parse(JSON.stringify(params)) as Sent);
          const text = texts[i++];
          if (text === undefined) throw new Error("模擬の応答が足りません");
          return {
            on(ev: string, cb: (t: string) => void) {
              if (ev === "text") cb(text);
              return this;
            },
            async finalMessage() {
              return {
                id: `msg_mock_${i}`, type: "message", role: "assistant", model: params.model, stop_reason: "end_turn",
                content: [{ type: "text", text }],
                usage: { input_tokens: 1000, output_tokens: 5000, cache_creation: null, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, iterations: null },
              };
            },
          };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, sent };
}

async function main() {
  const { generateDeck } = await import("@/lib/ai/generate");
  const { buildUserPrompt, SYSTEM } = await import("@/lib/ai/prompts");
  const { ADDITION_JSON_SCHEMA, DECK_JSON_SCHEMA, deckJsonSchema, fitDeckOutput, normalizeDeckOutput, QUIZ_ITEM_SCHEMA, SLIDE_ITEM_SCHEMA } = await import("@/lib/ai/schema");
  const { structuredOutputProblems } = await import("@/lib/ai/schema-limits");
  const { RULES_SCHEMA } = await import("@/lib/ai/policy-extract");
  const G = await import("@/lib/generate-options");

  // ============================================================== 1. 設定の読み取り
  console.log("\n■ 送られてきた設定の読み取り");
  check("省くと既定（標準・8問・全社員向け）", JSON.stringify(G.parseGenerateOptions(undefined)) === JSON.stringify({ length: "standard", quizCount: 8, audience: "all" }));
  check("決まった値は通す", JSON.stringify(G.parseGenerateOptions({ length: "long", quizCount: 10, audience: "manager" })) === JSON.stringify({ length: "long", quizCount: 10, audience: "manager" }));
  check("決まっていない長さは null", G.parseGenerateOptions({ length: "huge" }) === null);
  check("決まっていない問題数は null（7問・文字の \"8\"）", G.parseGenerateOptions({ quizCount: 7 }) === null && G.parseGenerateOptions({ quizCount: "8" }) === null);
  check("決まっていない対象は null", G.parseGenerateOptions({ audience: "ceo" }) === null);

  // ============================================================== 2. 指示と出力の形
  console.log("\n■ 設定が AI への指示と出力の形に入る");
  for (const length of ["short", "standard", "long"] as const) {
    for (const quizCount of [5, 8, 10]) {
      const schema = deckJsonSchema({ length, quizCount }) as unknown as {
        properties: Record<string, { type: string; description: string }>;
      };
      const spec = G.lengthSpec(length).slides;
      const p = schema.properties;
      const ok =
        p.slides.type === "array" && p.quiz.type === "array" && p.spare_quiz.type === "array" &&
        p.slides.description.includes(`${spec.min}〜${spec.max} 枚`) && p.quiz.description.includes(`ちょうど ${quizCount} 問`) &&
        p.spare_quiz.description.includes(`${G.SPARE_QUIZ} 問`);
      const problems = structuredOutputProblems(schema);
      check(`出力の形：${length}・${quizCount}問 → 配列・説明に ${spec.min}〜${spec.max} 枚・${quizCount} 問。構造化出力の制限に合う`, ok && problems.length === 0, problems.join(" / "));
    }
  }

  console.log("\n■ Claude API の構造化出力の制限（送る前に確かめる）");
  for (const [name, sch] of Object.entries({ "教材（従来の形）": DECK_JSON_SCHEMA, "自社規定の差し込み": ADDITION_JSON_SCHEMA, "社内規定の読み取り": RULES_SCHEMA })) {
    const problems = structuredOutputProblems(sch);
    check(`${name}の形は制限に合う`, problems.length === 0, problems.join(" / "));
  }
  // 2026-12-06 に本番で断られた形（スライド・問題を名前つきの必須項目で並べた）を、制限に合わないと判定できる
  const rejected = {
    type: "object", additionalProperties: false, required: ["slides", "quiz"],
    properties: {
      slides: { type: "object", additionalProperties: false, required: ["s01"], properties: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s${i + 1}`, SLIDE_ITEM_SCHEMA])) },
      quiz: { type: "object", additionalProperties: false, required: ["q01"], properties: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`q${i + 1}`, QUIZ_ITEM_SCHEMA])) },
    },
  };
  check("本番で断られた形（compiled grammar is too large）は「大きすぎる」と判定する", structuredOutputProblems(rejected).some((x) => x.includes("文法が大きすぎて")));
  check("使えない制約（minItems 2・maxItems・maxLength）を見つける",
    structuredOutputProblems({ type: "array", minItems: 2, maxItems: 5, items: { type: "string", maxLength: 3 } }).length === 3);
  check("additionalProperties: false のない形を見つける", structuredOutputProblems({ type: "object", properties: {} }).length === 1);
  {
    const { apiErrorSummary } = await import("@/lib/ai/usage");
    const e = Object.assign(new Error("400 {...}"), {
      status: 400, requestID: "req_test",
      error: { type: "error", error: { type: "invalid_request_error", message: "The compiled grammar is too large, which would cause performance issues." } },
    });
    const line = apiErrorSummary(e);
    check("断られた理由をログの1行にする（状態・種類・メッセージ・依頼の ID）",
      line === "status=400 type=invalid_request_error request_id=req_test message=The compiled grammar is too large, which would cause performance issues.", line);
  }

  for (const a of G.AUDIENCE_OPTIONS) {
    const p = buildUserPrompt({ keyword: "パスワード", options: { length: "short", quizCount: 5, audience: a.value } });
    check(`指示に対象「${a.label}」が入る`, p.includes(`対象：${a.label}`) && p.includes(a.prompt));
  }
  const pLong = buildUserPrompt({ keyword: "パスワード", options: { length: "long", quizCount: 10, audience: "all" } });
  check("指示に長さ（長め・合計 15〜18 枚）と問題数（ちょうど 10 問）が入る", pLong.includes("長め") && pLong.includes("合計 15〜18 枚") && pLong.includes("ちょうど 10 問"));
  check("自社のルールがないときは「自社のルール：0枚」", pLong.includes("company_rule（自社のルール）：0枚"));
  const pInst = buildUserPrompt({ keyword: "パスワード", instruction: "12文字以上", options: { length: "standard", quizCount: 8, audience: "all" } });
  check("追加指示があるときは自社のルールの枚数を指定", pInst.includes("company_rule（自社のルール）：1〜2枚"));
  check("固定の指示（キャッシュする部分）には枚数・問題数・対象の値を入れない", !/8〜12|5〜10 問|新入社員/.test(SYSTEM) && SYSTEM.includes("<deck_settings>"));
  check("差し込み用（options なし）の指示には <deck_settings> を入れない", !buildUserPrompt({ keyword: "x" }).includes("<deck_settings>"));

  // ============================================================== 3. 数を合わせる処理
  console.log("\n■ 数を合わせる処理（作り直さない）");
  const fit = (secs: Sec[], quiz: unknown[], spare: unknown[], length: "short" | "standard" | "long", quizCount: number) =>
    fitDeckOutput(normalizeDeckOutput(JSON.parse(output(secs, quiz, spare))), { length, quizCount });
  const q = (n: number, from = 1) => Array.from({ length: n }, (_, i) => question(from + i));

  let r = fit(sections({ intro: 1, incident: 1, risk: 1, rule: 7, summary: 1 }), q(10), [], "standard", 8);
  check("問題が多い（10問 → 8問）：後ろから削る", r.deck.quiz!.length === 8 && r.adjustments.some((x) => x.includes("2 問を削り")), r.adjustments.join(" / "));
  r = fit(sections({ intro: 1, incident: 1, risk: 1, rule: 7, summary: 1 }), [...q(7), question(8, true)], [question(91), question(92)], "standard", 8);
  const qs = r.deck.quiz as { question: string }[];
  check("形式に合わない問題は外し、予備の問題で足す（8問のまま）", qs.length === 8 && qs[7].question.startsWith("問題91") && !qs.some((x) => x.question.startsWith("問題8：")), r.adjustments.join(" / "));
  r = fit(sections({ intro: 1, incident: 1, risk: 1, rule: 7, summary: 1 }), q(6), [question(91), question(92)], "standard", 8);
  check("問題が足りない（6問）：予備の2問を足して8問", r.deck.quiz!.length === 8, r.adjustments.join(" / "));
  r = fit(sections({ intro: 1, incident: 2, risk: 2, rule: 7, summary: 1 }), q(8), [], "standard", 8);
  const secOf = (x: typeof r) => (x.deck.slides as { section: string }[]).map((s) => s.section);
  check("スライドが多い（13枚 → 12枚）：一般ルールの後ろから削る", secOf(r).length === 12 && secOf(r).filter((x) => x === "rule").length === 6 && secOf(r).at(-1) === "summary", r.adjustments.join(" / "));
  r = fit(sections({ intro: 1, incident: 1, risk: 1, summary: 1 }), q(5), [], "short", 5);
  // 一般ルールのない4枚 → 分けられるのはリスク・事例だけで、短めでは各部の上限が1枚なので分けない
  check("分けると部の上限を超えるときは分けない（4枚のまま。確認で作り直しになる）", secOf(r).length === 4);
  {
    const secs = sections({ intro: 1, incident: 1, risk: 1, rule: 1, summary: 1 }).filter((x) => x !== "risk");
    const raw = JSON.parse(output(secs, q(5)));
    raw.slides[2].narration = SENT.repeat(4); // 一般ルールのスライドのナレーションを長くする
    const rr = fitDeckOutput(normalizeDeckOutput(raw), { length: "short", quizCount: 5 });
    const ss = rr.deck.slides as { section: string; title: string; bullets: string[]; narration: string }[];
    check(
      "スライドが足りない（4枚 → 5枚）：一般ルールのスライドを要点とナレーションで2枚に分ける",
      ss.length === 5 && ss[2].bullets.length === 1 && ss[3].bullets.length === 1 && ss[3].title.endsWith("（続き）") &&
        ss[2].narration.length >= 80 && ss[3].narration.length >= 80,
      rr.adjustments.join(" / "),
    );
  }

  // ============================================================== 4. 模擬の生成（呼び出しの回数・送った内容）
  console.log("\n■ 模擬の生成（Claude API は呼ばない）");
  const cases: { length: "short" | "standard" | "long"; quizCount: number; secs: Sec[] }[] = [
    { length: "short", quizCount: 5, secs: sections({ intro: 1, incident: 1, risk: 1, rule: 1, summary: 1 }) },
    { length: "standard", quizCount: 8, secs: sections({ intro: 1, incident: 2, risk: 2, rule: 4, summary: 1 }) },
    { length: "long", quizCount: 10, secs: sections({ intro: 1, incident: 2, risk: 2, rule: 9, summary: 1 }) },
  ];
  for (const c of cases) {
    const m = mockClient([output(c.secs, q(c.quizCount))]);
    const out = await generateDeck({ keyword: "パスワード", options: { length: c.length, quizCount: c.quizCount, audience: "new_hire" } }, () => {}, undefined, { client: m.client });
    const sch = m.sent[0]?.output_config.format.schema as { properties: { quiz: { description: string } } };
    check(
      `${c.length}・${c.quizCount}問：成功・呼び出し1回・${out.deck?.slides.length}枚・${out.deck?.quiz.length}問`,
      out.status === "succeeded" && m.sent.length === 1 && out.deck?.slides.length === c.secs.length && out.deck?.quiz.length === c.quizCount,
      out.error ?? "",
    );
    check(`  送った形と指示に問題数（ちょうど ${c.quizCount} 問）・指示に新入社員向け`,
      sch.properties.quiz.description.includes(`ちょうど ${c.quizCount} 問`) && m.sent[0].messages[0].content.includes(`ちょうど ${c.quizCount} 問`) &&
        m.sent[0].messages[0].content.includes("対象：新入社員向け") && structuredOutputProblems(sch).length === 0);
  }
  {
    // 数が合わない出力（問題 10・スライド 13）→ 作り直さずに合わせる
    const m = mockClient([output(sections({ intro: 1, incident: 2, risk: 2, rule: 7, summary: 1 }), q(10))]);
    const out = await generateDeck({ keyword: "パスワード", options: { length: "standard", quizCount: 8, audience: "all" } }, () => {}, undefined, { client: m.client });
    check("数が合わない出力は削って合わせる（呼び出し1回・12枚・8問）", out.status === "succeeded" && m.sent.length === 1 && out.deck?.slides.length === 12 && out.deck?.quiz.length === 8, out.adjustments?.join(" / ") ?? out.error ?? "");
    check("合わせたことを記録に残す（adjustments）", (out.adjustments?.length ?? 0) >= 2);
  }
  {
    const m = mockClient([output(sections({ intro: 1, incident: 1, risk: 1, rule: 7, summary: 1 }), [...q(7), question(8, true)])]);
    const out = await generateDeck({ keyword: "パスワード", options: { length: "standard", quizCount: 8, audience: "all" } }, () => {}, undefined, { client: m.client });
    check("形式に合わない問題は予備と入れ替える（作り直さない・呼び出し1回）", out.status === "succeeded" && m.sent.length === 1 && out.deck?.quiz.length === 8);
  }
  {
    // 予備で足りないとき（予備も形式に合わない）は、理由を添えて作り直す（従来どおり）
    const m = mockClient([
      output(sections({ intro: 1, incident: 1, risk: 1, rule: 7, summary: 1 }), [...q(7), question(8, true)], [question(91, true), question(92, true)]),
      output(sections({ intro: 1, incident: 1, risk: 1, rule: 7, summary: 1 }), q(8)),
    ]);
    const out = await generateDeck({ keyword: "パスワード", options: { length: "standard", quizCount: 8, audience: "all" } }, () => {}, undefined, { client: m.client });
    check("形式そのものが直せないときは作り直す（呼び出し2回）", out.status === "succeeded" && m.sent.length === 2);
  }
  {
    const m = mockClient([output(sections({ intro: 1, incident: 2, risk: 2, rule: 4, summary: 1 }), q(8))]);
    const out = await generateDeck({ keyword: "パスワード" }, () => {}, undefined, { client: m.client });
    check("設定を省くと既定（標準・8問・全社員向け）", out.status === "succeeded" && m.sent[0].messages[0].content.includes("対象：全社員向け") && out.deck?.quiz.length === 8);
  }

  // ============================================================== 5. 見込み
  console.log("\n■ 生成前の見込み");
  const basis = { price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite5m: 5 }, usdJpy: 150, renderUsdPerHour: 0.63 };
  const e = (length: "short" | "standard" | "long", quizCount = 8) => G.estimateGeneration({ length, quizCount, audience: "all" }, basis);
  const s = e("short"), st = e("standard"), l = e("long");
  check("長いほど API の料金・書き出し時間が増える", s.apiUsd!.max < st.apiUsd!.min && st.apiUsd!.max < l.apiUsd!.min && s.renderMinutes.max < st.renderMinutes.min && st.renderMinutes.max < l.renderMinutes.min);
  check("問題数が多いほど API の料金が増える", e("standard", 5).apiUsd!.min < e("standard", 10).apiUsd!.min);
  check("標準・8問の API の料金は 1回 0.2〜0.4 ドルの範囲", st.apiUsd!.min > 0.2 && st.apiUsd!.max < 0.4, `${st.apiUsd!.min.toFixed(3)}〜${st.apiUsd!.max.toFixed(3)} ドル`);
  check("標準の書き出し時間は本番の実績（10枚・11分の動画で 28.6 分）に合う", Math.abs(G.estimateGeneration({ length: "standard", quizCount: 8, audience: "all" }, basis).renderMinutes.min - 28.6) < 0.01, G.rangeText(st.renderMinutes, "分"));
  check("円は為替で換算", Math.abs(st.apiJpy!.min - st.apiUsd!.min * 150) < 1e-9);
  check("単価のないモデルは料金を出さない（null）", G.estimateGeneration(G.DEFAULT_GENERATE_OPTIONS, { ...basis, price: null }).apiUsd === null);

  console.log(failures === 0 ? "\nすべて成功しました" : `\n${failures} 件失敗しました`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
