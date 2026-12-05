/**
 * 標準教材（全社共通。IPA などの公開資料を根拠にした教材）の運営用スクリプト（T14）。
 * 標準教材は運営が登録・確認する。状態は3段階：
 *   AI下書き          … 下書きの版。受講者には配信できない（会社の管理者の一覧にも出ない）
 *   確認済み（監修前） … 運営が内容を確認して承認した版。配信できる。画面に「監修前」と表示
 *   監修済み          … 監修者（青木様）の監修を反映して承認した版
 *
 * 使い方（npm run ops:standard -- <コマンド> ...）：
 *   list                                  一覧（状態・版・スライド数）
 *   generate [--only <slug,...>] --by <運営のメール>
 *                                         決まったテーマの AI下書きを作る（1本 約20〜25円。既に下書きがあるテーマは飛ばす）
 *   export <slug> [--out <フォルダ>]        確認用の HTML と、修正用の JSON を書き出す（既定 standard-review/）
 *   import <slug> <JSONファイル> --by <メール>
 *                                         修正した JSON で下書きを置き換える（下書きがなければ新しい版の下書きを作る）
 *   approve <slug> --by <メール> [--supervised]
 *                                         下書きを承認する（確認済み・監修前）。--supervised なら監修済みとして承認
 *   supervise <slug> --by <メール>          承認済みの版を、内容を変えずに「監修済み」にする（監修で修正がなかったとき）
 *
 * DB の所有者ロールで直接操作する（scripts/ops/_ops.ts）。生成の費用は ai_generations に種類「標準教材の作成」（standard_deck）、
 * 運営のユーザー・パートナー（--partner、既定はパートナーが1社ならその会社）・会社なしの行として記録する（月の生成回数には数えない）。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Client } from "pg";

import { generateDeck } from "@/lib/ai/generate";
import { recordParams, type ApiCallRecord } from "@/lib/ai/usage";
import { aiConfig } from "@/lib/ai/config";
import { deckSha256 } from "@/lib/deck-hash";
import { estimateMinutes, MINUTES_RULE, QUIZ_CATEGORIES, SECTION_LABEL, slideTextProblems, standardDeckProblems, structureProblems } from "@/lib/deck-rules";
import { sourceHeading, sourceLabel, toSources } from "@/lib/sources";
import type { SlideDeck } from "@/lib/types";

import { connectOwner, readArgs } from "./_ops";

/**
 * 標準教材のテーマ（slug はそのまま教材の識別子になる。既存の3本は同じ slug の新しい版として作る）。
 * outline は扱う範囲の説明で、AI には「自社のルール」ではなくテーマの範囲として渡す
 */
const THEMES: { slug: string; keyword: string; outline: string }[] = [
  { slug: "security-policy", keyword: "情報セキュリティ基本方針", outline: "情報セキュリティ基本方針とは何か、従業員一人ひとりの役割と、守るべき基本（機密性・完全性・可用性）を、中小企業の従業員向けに説明する" },
  { slug: "personal-info", keyword: "個人情報の取り扱い", outline: "個人情報保護法の基本（取得・利用目的・第三者提供・安全管理）と、日常業務での取り扱いの注意点を説明する" },
  { slug: "password-mfa", keyword: "パスワードと多要素認証", outline: "推測されにくいパスワードの作り方、使い回しの危険、パスワード管理ツール、多要素認証の必要性を説明する" },
  { slug: "phishing", keyword: "標的型メール攻撃への対策", outline: "標的型メール・フィッシングの手口と見分け方、開いてしまったときの初動を説明する" },
  { slug: "telework", keyword: "テレワークと情報の持ち出し", outline: "テレワーク時の通信・端末・作業場所の注意点と、PC や書類・USB メモリの持ち出しのルールを説明する" },
  { slug: "incident-report", keyword: "インシデントの報告", outline: "情報セキュリティインシデント（紛失・誤送信・ウイルス感染など）に気づいたときの、すぐ報告する理由と報告の手順を説明する" },
  { slug: "sns", keyword: "SNSの利用", outline: "業務に関わる情報を SNS に書かない理由、私的利用での注意点、炎上・なりすましのリスクを説明する" },
  { slug: "outsourcing", keyword: "委託先の管理", outline: "業務を外部に委託するときの情報セキュリティ（委託先の選定・契約・監督）と、従業員が気をつけることを説明する" },
];

type Args = Record<string, string | true>;

function arg(a: Args, name: string): string | null {
  const v = a[name];
  return typeof v === "string" ? v : null;
}

async function operator(db: Client, a: Args): Promise<string> {
  const email = arg(a, "by");
  if (!email) throw new Error("--by <運営のメールアドレス> を指定してください（承認者・作成者として記録します）");
  const { rows } = await db.query<{ id: string }>("select id from auth.users where lower(email) = lower($1)", [email]);
  if (!rows[0]) throw new Error("そのメールアドレスのユーザーが見つかりません");
  return rows[0].id;
}

async function partnerId(db: Client, a: Args): Promise<string> {
  const slug = arg(a, "partner");
  const { rows } = slug
    ? await db.query<{ id: string }>("select id from public.partners where slug = $1", [slug])
    : await db.query<{ id: string }>("select id from public.partners");
  if (rows.length !== 1) throw new Error("--partner <パートナーの slug> を指定してください（生成の費用の記録先）");
  return rows[0].id;
}

async function findCourse(db: Client, slug: string) {
  const { rows } = await db.query<{ id: string; title: string; current_version_id: string | null }>(
    "select id, title, current_version_id from public.courses where scope = 'standard' and slug = $1",
    [slug],
  );
  return rows[0] ?? null;
}

async function draftOf(db: Client, courseId: string) {
  const { rows } = await db.query<{ id: string; version_no: number }>(
    "select id, version_no from public.course_versions where course_id = $1 and status = 'draft' order by version_no desc limit 1",
    [courseId],
  );
  return rows[0] ?? null;
}

async function readDeck(db: Client, versionId: string): Promise<SlideDeck> {
  const v = await db.query<{ title: string; description: string; keyword: string; estimated_minutes: number }>(
    `select c.title, c.description, c.keyword, c.estimated_minutes from public.course_versions v
       join public.courses c on c.id = v.course_id where v.id = $1`,
    [versionId],
  );
  const slides = await db.query(
    "select title, bullets, narration, layout, visual, emphasis, sources, section from public.slides where course_version_id = $1 order by position",
    [versionId],
  );
  const quiz = await db.query(
    "select question, options, answer_index, explanation, option_explanations, category from public.quizzes where course_version_id = $1 order by position",
    [versionId],
  );
  const c = v.rows[0];
  const deck: SlideDeck = {
    keyword: c.keyword || c.title,
    title: c.title,
    description: c.description,
    estimated_minutes: c.estimated_minutes,
    slides: slides.rows.map((s) => ({
      title: s.title,
      bullets: s.bullets ?? [],
      narration: s.narration,
      ...(s.layout ? { layout: s.layout } : {}),
      ...(typeof s.visual === "string" ? { visual: s.visual } : {}),
      ...(Array.isArray(s.emphasis) ? { emphasis: s.emphasis } : {}),
      ...(s.section ? { section: s.section } : {}),
      sources: toSources(s.sources),
    })),
    quiz: quiz.rows.map((q) => ({
      question: q.question,
      options: q.options,
      answer_index: q.answer_index,
      ...(q.explanation ? { explanation: q.explanation } : {}),
      ...(q.option_explanations ? { option_explanations: q.option_explanations } : {}),
      ...(q.category ? { category: q.category } : {}),
    })),
  };
  // 標準教材の所要時間は中身から計算する（ナレーション 1分300字・1問30秒）。所要時間は教材ごとに1つなので、
  // 承認済みの版がある教材の下書きでも、計算値で確認・承認できるようにする
  deck.estimated_minutes = estimateMinutes(deck);
  return deck;
}

/** 標準教材の下書きの版を作る（教材がなければ作る）か、既存の下書きの中身を置き換える。版の ID を返す */
async function writeDraft(db: Client, slug: string, deck: SlideDeck, userId: string, note: string, generatedBy: "ai" | "manual"): Promise<{ versionId: string; versionNo: number }> {
  await db.query("begin");
  try {
    let course = await findCourse(db, slug);
    if (!course) {
      const { rows } = await db.query<{ id: string; title: string }>(
        `insert into public.courses (scope, slug, title, description, keyword, estimated_minutes, created_by)
         values ('standard', $1, $2, $3, $4, $5, $6) returning id, title`,
        [slug, deck.title ?? deck.keyword, deck.description ?? "", deck.keyword, deck.estimated_minutes ?? 10, userId],
      );
      course = { ...rows[0], current_version_id: null };
    } else if (!course.current_version_id) {
      // まだ一度も承認していない標準教材は、教材の名前も下書きに合わせる
      await db.query("update public.courses set title = $2, description = $3, estimated_minutes = $4, updated_at = now() where id = $1", [
        course.id, deck.title ?? deck.keyword, deck.description ?? "", deck.estimated_minutes ?? 10,
      ]);
    }
    let draft = await draftOf(db, course.id);
    if (draft) {
      await db.query("update public.course_versions set change_note = $2, generated_by = $3 where id = $1", [draft.id, note, generatedBy]);
      await db.query("delete from public.slides where course_version_id = $1", [draft.id]);
      await db.query("delete from public.quizzes where course_version_id = $1", [draft.id]);
    } else {
      const { rows } = await db.query<{ id: string; version_no: number }>(
        `insert into public.course_versions (course_id, version_no, status, change_note, generated_by, created_by)
         select $1, coalesce(max(version_no), 0) + 1, 'draft', $2, $3, $4 from public.course_versions where course_id = $1
         returning id, version_no`,
        [course.id, note, generatedBy, userId],
      );
      draft = rows[0];
    }
    for (const [i, s] of deck.slides.entries()) {
      await db.query(
        `insert into public.slides (course_version_id, position, title, bullets, narration, layout, visual, emphasis, sources, section)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)`,
        [draft.id, i + 1, s.title, s.bullets, s.narration, s.layout ?? null, s.visual ? JSON.stringify(s.visual) : null,
          s.emphasis ? JSON.stringify(s.emphasis) : null, JSON.stringify(s.sources ?? []), s.section ?? null],
      );
    }
    for (const [i, q] of deck.quiz.entries()) {
      await db.query(
        `insert into public.quizzes (course_version_id, position, question, options, answer_index, explanation, option_explanations, category)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [draft.id, i + 1, q.question, q.options, q.answer_index, q.explanation ?? null, q.option_explanations ?? null, q.category ?? null],
      );
    }
    await db.query("commit");
    return { versionId: draft.id, versionNo: draft.version_no };
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
}

async function cmdList(db: Client) {
  const { rows } = await db.query<{ slug: string; title: string; cur: number | null; supervision: string | null; draft: number | null; slides: number }>(`
    select c.slug, c.title, cv.version_no as cur, cv.supervision,
           (select max(version_no) from public.course_versions v where v.course_id = c.id and v.status = 'draft') as draft,
           (select count(*)::int from public.slides s where s.course_version_id = coalesce(
              (select id from public.course_versions v where v.course_id = c.id and v.status = 'draft' order by version_no desc limit 1),
              c.current_version_id)) as slides
      from public.courses c left join public.course_versions cv on cv.id = c.current_version_id
     where c.scope = 'standard' and c.archived_at is null order by c.slug`);
  for (const r of rows) {
    const state = r.cur
      ? `第${r.cur}版 ${r.supervision === "supervised" ? "監修済み" : "確認済み（監修前）"}`
      : "未承認";
    console.log(`${r.slug.padEnd(16)} ${state}${r.draft ? `／第${r.draft}版 AI下書き` : ""}　${r.slides}枚　${r.title}`);
  }
  const missing = THEMES.filter((t) => !rows.some((r) => r.slug === t.slug));
  if (missing.length > 0) console.log(`未作成のテーマ：${missing.map((t) => t.slug).join(", ")}`);
}

async function cmdGenerate(db: Client, a: Args) {
  const cfg = aiConfig();
  if (!cfg.model || !cfg.hasKey) throw new Error("ANTHROPIC_MODEL / ANTHROPIC_API_KEY が設定されていません（.env.local）");
  const userId = await operator(db, a);
  const partner = await partnerId(db, a);
  const only = arg(a, "only")?.split(",").map((x) => x.trim());
  const themes = THEMES.filter((t) => !only || only.includes(t.slug));
  for (const t of themes) {
    const course = await findCourse(db, t.slug);
    if (course && (await draftOf(db, course.id))) {
      console.log(`${t.slug}：下書きがあるので飛ばします（作り直すなら import で置き換えるか、下書きを承認してから）`);
      continue;
    }
    const { rows } = await db.query<{ id: string }>(
      `insert into public.ai_generations (partner_id, tenant_id, user_id, keyword, model, kind)
       values ($1, null, $2, $3, $4, 'standard_deck') returning id`,
      [partner, userId, `標準教材：${t.keyword}`, cfg.model],
    );
    const genId = rows[0].id;
    const t0 = Date.now();
    process.stdout.write(`${t.slug}：生成中…`);
    const calls: ApiCallRecord[] = [];
    const out = await generateDeck({ keyword: t.keyword, outline: t.outline, standard: true, companyName: null, policyRules: [] }, (p) => {
      if (p.type === "retry") process.stdout.write("（作り直し）");
    }, undefined, { onCall: (c) => void calls.push(c) });
    // Claude API の使用量（呼び出しごと。運営の分＝会社なし。API 使用量の画面に出る）
    for (const c of calls) {
      await db.query(
        `insert into public.ai_api_calls (partner_id, tenant_id, user_id, feature, generation_id, attempt, requested_model, model,
           fallback_count, status, error_code, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, duration_ms, cost_usd)
         values ($1, null, $2, 'standard_deck', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [partner, userId, genId, ...recordParams(c)],
      );
    }
    await db.query(
      `update public.ai_generations set status = $2, attempts = $3, input_tokens = $4, output_tokens = $5, duration_ms = $6,
              error = $7, model = $8, finished_at = now() where id = $1`,
      [genId, out.status, out.attempts, out.inputTokens, out.outputTokens, Date.now() - t0, out.error, out.model],
    );
    if (!out.deck) {
      console.log(` 失敗（${out.error}）`);
      continue;
    }
    // AI の書いた「追加指示から作った」の印は、標準教材では使わない（会社のルールではないため）
    const deck: SlideDeck = {
      ...out.deck,
      keyword: t.keyword,
      slides: out.deck.slides.map((s) => ({ ...s, sources: (s.sources ?? []).filter((x) => x.kind === "public") })),
    };
    deck.estimated_minutes = estimateMinutes(deck);
    const v = await writeDraft(db, t.slug, deck, userId, "AI下書き（標準教材）", "ai");
    await db.query("update public.ai_generations set course_version_id = $2 where id = $1", [genId, v.versionId]);
    console.log(` 第${v.versionNo}版の AI下書き（${deck.slides.length}枚・${deck.quiz.length}問・${Math.round((Date.now() - t0) / 1000)}秒・入力 ${out.inputTokens}／出力 ${out.outputTokens} トークン）`);
  }
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function reviewHtml(slug: string, versionNo: number, deck: SlideDeck): string {
  const slides = deck.slides
    .map(
      (s, i) => `<section class="slide"><p class="meta">${i + 1}枚目　${s.section ? esc(SECTION_LABEL[s.section] ?? s.section) : ""}</p>
<h2>${esc(s.title)}</h2><ul>${s.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>
<p class="narr"><b>ナレーション：</b>${esc(s.narration)}</p>
<p class="src">${sourceHeading(s.section)}：${(s.sources ?? []).map((x) => esc(sourceLabel(x))).join(" ／ ") || "（なし）"}</p></section>`,
    )
    .join("\n");
  const quiz = deck.quiz
    .map(
      (q, i) => `<section class="quiz"><h3>問${i + 1}．${esc(q.question)}</h3><ol type="A">${q.options
        .map((o, k) => `<li${k === q.answer_index ? ' class="ok"' : ""}>${esc(o)}${k === q.answer_index ? "（正解）" : ""}${q.option_explanations?.[k] ? `<br><small>${esc(q.option_explanations[k])}</small>` : ""}</li>`)
        .join("")}</ol><p><b>解説：</b>${esc(q.explanation ?? "")}</p></section>`,
    )
    .join("\n");
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><title>${esc(deck.title ?? slug)} 第${versionNo}版（確認用）</title>
<style>body{font-family:sans-serif;max-width:900px;margin:24px auto;padding:0 16px;line-height:1.7;color:#1f2937}
.slide,.quiz{border:1px solid #d1d5db;border-radius:6px;padding:12px 16px;margin:12px 0}.meta{color:#6b7280;font-size:12px;margin:0}
h2{margin:4px 0}.narr{background:#f3f4f6;padding:8px;border-radius:4px;font-size:14px}.src{color:#6b7280;font-size:12px}
.ok{font-weight:bold;color:#047857}small{color:#6b7280;font-weight:normal}.check{background:#fffbeb;border:1px solid #f59e0b;padding:8px 16px;border-radius:6px}</style>
<h1>${esc(deck.title ?? slug)}　第${versionNo}版（AI下書き・確認用）</h1>
<p>${esc(deck.description ?? "")}　目安 ${deck.estimated_minutes ?? "-"} 分（ナレーション ${MINUTES_RULE.narrationCharsPerMinute}字＝1分・1問${MINUTES_RULE.minutesPerQuestion * 60}秒で計算）・${deck.slides.length}枚・${deck.quiz.length}問</p>
<div class="check"><b>確認すること</b><ul>
<li>内容が正しいか（法律・制度の説明、数値、用語）。最新の公開資料と食い違っていないか</li>
<li>出典の資料が、そのスライドの根拠として適切か</li>
<li>確認テストの正解が1つに決まるか。解説が正解の理由になっているか</li>
<li>特定の会社だけのルールが混ざっていないか（標準教材は全社共通）</li></ul>
直すときは、同じフォルダの ${esc(slug)}.json を編集して <code>npm run ops:standard -- import ${esc(slug)} &lt;JSON&gt; --by &lt;メール&gt;</code> で取り込みます。</div>
${slides}
<h2>確認テスト</h2>
${quiz}
</html>`;
}

async function cmdExport(db: Client, slug: string, a: Args) {
  const course = await findCourse(db, slug);
  if (!course) throw new Error(`標準教材 ${slug} が見つかりません`);
  const draft = await draftOf(db, course.id);
  const versionId = draft?.id ?? course.current_version_id;
  if (!versionId) throw new Error("書き出せる版がありません");
  const { rows } = await db.query<{ version_no: number }>("select version_no from public.course_versions where id = $1", [versionId]);
  const deck = await readDeck(db, versionId);
  const out = arg(a, "out") ?? "standard-review";
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${slug}.html`), reviewHtml(slug, rows[0].version_no, deck), "utf8");
  writeFileSync(join(out, `${slug}.json`), JSON.stringify(deck, null, 2) + "\n", "utf8");
  console.log(`${join(out, `${slug}.html`)}（確認用）と ${join(out, `${slug}.json`)}（修正用）を書き出しました（第${rows[0].version_no}版${draft ? "・AI下書き" : ""}）`);
}

async function cmdImport(db: Client, slug: string, file: string, a: Args) {
  const userId = await operator(db, a);
  const deck = JSON.parse(readFileSync(file, "utf8")) as SlideDeck;
  if (!Array.isArray(deck.slides) || deck.slides.length === 0 || !Array.isArray(deck.quiz) || deck.quiz.length === 0) {
    throw new Error("JSON に slides と quiz が必要です（export で書き出した形のまま編集してください）");
  }
  const problems: string[] = [];
  const categories = QUIZ_CATEGORIES.map((c) => c.key) as string[];
  for (const [i, q] of deck.quiz.entries()) {
    if (!(q.answer_index >= 0 && q.answer_index < q.options.length)) problems.push(`問${i + 1}：answer_index が選択肢の範囲外です`);
    if (q.option_explanations && q.option_explanations.length !== q.options.length) problems.push(`問${i + 1}：選択肢の解説の数が選択肢と違います`);
    if (!q.category || !categories.includes(q.category)) problems.push(`問${i + 1}：category が決まった10種類のどれでもありません`);
  }
  deck.slides.forEach((s, i) => slideTextProblems(s).forEach((x) => problems.push(`スライド${i + 1}：${x}`)));
  problems.push(...structureProblems(deck.slides.map((s) => s.section ?? "rule"), "none", { standard: true }));
  problems.push(...standardDeckProblems(deck));
  if (problems.length > 0) throw new Error(`取り込めません：\n- ${problems.slice(0, 30).join("\n- ")}`);
  // 所要時間は計算値に揃える（ナレーション 1分300字・1問30秒）
  const before = deck.estimated_minutes;
  deck.estimated_minutes = estimateMinutes(deck);
  const v = await writeDraft(db, slug, deck, userId, arg(a, "note") ?? "運営が修正", "manual");
  console.log(`${slug}：第${v.versionNo}版の下書きを置き換えました（所要時間 ${before ?? "-"} → ${deck.estimated_minutes} 分）`);
}

async function cmdApprove(db: Client, slug: string, a: Args) {
  const userId = await operator(db, a);
  const supervised = a.supervised === true;
  const course = await findCourse(db, slug);
  if (!course) throw new Error(`標準教材 ${slug} が見つかりません`);
  const draft = await draftOf(db, course.id);
  if (!draft) throw new Error("承認する下書きがありません");
  const deck = await readDeck(db, draft.id);
  await db.query("begin");
  try {
    await db.query(
      `update public.course_versions set status = 'approved', approved_at = now(), approved_by = $2, content_sha256 = $3, supervision = $4
        where id = $1 and status = 'draft'`,
      [draft.id, userId, deckSha256(deck), supervised ? "supervised" : "unsupervised"],
    );
    if (course.current_version_id) {
      await db.query("update public.course_versions set status = 'retired' where id = $1 and status = 'approved'", [course.current_version_id]);
    }
    await db.query(
      "update public.courses set current_version_id = $2, title = $3, description = $4, estimated_minutes = $5, updated_at = now() where id = $1",
      [course.id, draft.id, deck.title ?? deck.keyword, deck.description ?? "", deck.estimated_minutes ?? 10],
    );
    await db.query("commit");
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
  console.log(`${slug}：第${draft.version_no}版を承認しました（${supervised ? "監修済み" : "確認済み・監修前"}）。各社の管理者の教材ライブラリに表示され、配信できます`);
}

async function cmdSupervise(db: Client, slug: string, a: Args) {
  await operator(db, a);
  const course = await findCourse(db, slug);
  if (!course?.current_version_id) throw new Error("承認済みの版がありません");
  await db.query("update public.course_versions set supervision = 'supervised' where id = $1 and status = 'approved'", [course.current_version_id]);
  console.log(`${slug}：承認済みの版を「監修済み」にしました（内容は変えていません）`);
}

async function main() {
  const [cmd, p1, p2] = process.argv.slice(2).filter((x, i, all) => !x.startsWith("--") && !(i > 0 && all[i - 1].startsWith("--") && all[i - 1] !== "--supervised"));
  const a = readArgs();
  const db = await connectOwner();
  try {
    if (cmd === "list") await cmdList(db);
    else if (cmd === "generate") await cmdGenerate(db, a);
    else if (cmd === "export" && p1) await cmdExport(db, p1, a);
    else if (cmd === "import" && p1 && p2) await cmdImport(db, p1, p2, a);
    else if (cmd === "approve" && p1) await cmdApprove(db, p1, a);
    else if (cmd === "supervise" && p1) await cmdSupervise(db, p1, a);
    else {
      console.log("使い方：npm run ops:standard -- list | generate --by <メール> [--only a,b] | export <slug> | import <slug> <JSON> --by <メール> | approve <slug> --by <メール> [--supervised] | supervise <slug> --by <メール>");
      process.exitCode = 1;
    }
  } finally {
    await db.end();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : "失敗しました");
  process.exitCode = 1;
});
