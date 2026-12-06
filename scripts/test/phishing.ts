/**
 * 標的型攻撃メール訓練（0022）の確認：npm run test:phishing
 * 組み込みの Postgres（PGlite）にマイグレーションを当て、アプリの DAL を app_user（RLS つき）でそのまま動かす。
 * 本物の Claude API・Resend にはつながない（AI は模擬の応答、メールは模擬の送信）。
 * - 文面の決まり：実在の企業名・URL・電話番号・だまし取る言葉は使えない。差出人は書いた呼び方のまま（送信元は no-reply@e-and-n.co.jp）、本文の末尾に報告の案内。送る前に事前の周知の確認が要る
 * - AI のプロンプトに守る決まりがある。決まりに合わない出力は作り直す。使用量を記録する
 * - 送り先は自社の有効な受講者でメールアドレスがある人だけ（他社の受講者・無効の人には送れない）
 * - 訓練用リンク・報告用リンクの記録、報告済みの記録と取り消し、送った後は直せない・消せない、記録は追記のみ
 * - 他社の管理者・閲覧のみの管理者・OEM は見られない・操作できない。OEM は会社ごとの集計だけ（5人未満は数を出さない）
 * - プランで使えない会社は作れない
 * テスト用のデータは、この中だけのパートナー・会社（test-phish-*）に入れる
 */
import { join } from "node:path";

import type Anthropic from "@anthropic-ai/sdk";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

process.env.ANTHROPIC_API_KEY = "test-dummy-key-never-used";
process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
process.env.ANTHROPIC_MODEL = "claude-opus-5-5";
process.env.APP_BASE_URL = "http://localhost:3100";
process.env.MAIL_DAILY_LIMIT = "100";
delete process.env.AI_PRICING_JSON;
delete process.env.RESEND_API_KEY;

const root = process.cwd();
let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};

const CLEAN = {
  title: "12月の訓練",
  theme: "社内システムの再ログイン",
  difficulty: "normal",
  senderKind: "internal",
  senderName: "情報システム担当",
  subject: "【至急】社内ポータルの再ログインのお願い",
  body: "各位\n\n社内ポータルの更新に伴い、本日中に再ログインをお願いします。\n\n{{訓練リンク}}\n\n本日17時を過ぎると利用できなくなります。\n\n情報システム担当",
  hints: ["期限で急がせている", "いつもと違う手順を求めている"],
  reportGuide: "不審なメールは情報システム担当（内線1234）へ",
  source: "manual" as const,
};

function mockClient(texts: string[]) {
  let i = 0;
  const client = {
    beta: {
      messages: {
        stream() {
          const text = texts[i++];
          if (text === undefined) throw new Error("模擬の応答が足りません");
          return {
            on() {
              return this;
            },
            async finalMessage() {
              return {
                id: `msg_${i}`, type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn",
                content: [{ type: "text", text }],
                usage: { input_tokens: 300, output_tokens: 1200, cache_read_input_tokens: 0, cache_creation_input_tokens: 900, cache_creation: null, iterations: null },
              };
            },
          };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, used: () => i };
}

async function main() {
  const content = await import("@/lib/phishing/content");
  const { checkContent, buildTrainingMail, LINK_PLACEHOLDER } = content;

  console.log("\n■ 文面の決まり（lib/phishing/content.ts）");
  check("決まりに合う文面は通る", checkContent(CLEAN).length === 0, checkContent(CLEAN).join(" / "));
  const bad = (patch: Partial<typeof CLEAN>, re: RegExp, label: string) => {
    const p = checkContent({ ...CLEAN, ...patch });
    check(label, p.some((x) => re.test(x)), p.join(" / ") || "通ってしまった");
  };
  bad({ subject: "Amazon のご注文の確認" }, /実在/, "件名に実在の企業名（Amazon）は使えない");
  bad({ senderName: "ヤマト運輸 お客様センター" }, /実在/, "差出人に実在の企業名（ヤマト運輸）は使えない");
  bad({ body: `国税庁からのお知らせです。\n${LINK_PLACEHOLDER}` }, /実在/, "本文に実在の公的機関（国税庁）は使えない");
  bad({ body: `Microsoft 365 のパスワードの期限です。\n${LINK_PLACEHOLDER}` }, /実在/, "本文に実在のサービス（Microsoft 365）は使えない");
  bad({ hints: ["楽天を名乗っている"] }, /実在/, "見分けるポイントにも実在の名前は使えない");
  bad({ body: `こちらから：https://example.jp/login\n${LINK_PLACEHOLDER}` }, /URL/, "本文に URL は書けない（リンクは差し込み位置だけ）");
  bad({ body: `portal-login.co.jp で確認してください\n${LINK_PLACEHOLDER}` }, /URL/, "本文にドメインは書けない");
  bad({ body: `問い合わせ：03-1234-5678\n${LINK_PLACEHOLDER}` }, /電話/, "本文に電話番号は書けない");
  bad({ body: `info@corp.example に返信してください\n${LINK_PLACEHOLDER}` }, /メールアドレス/, "本文にメールアドレスは書けない");
  bad({ body: `カード番号を返信してください\n${LINK_PLACEHOLDER}` }, /求める言葉/, "カード番号などを求める文面は使えない");
  bad({ body: "リンクがない本文" }, /差し込み位置/, "訓練用リンクの差し込み位置がないと使えない");
  bad({ body: `${LINK_PLACEHOLDER}\n${LINK_PLACEHOLDER}` }, /差し込み位置/, "差し込み位置が2つあると使えない");
  check("「オンライン」「ガイドライン」は実在名に当たらない", checkContent({ ...CLEAN, body: `オンラインのガイドラインです\n${LINK_PLACEHOLDER}` }).length === 0);

  const mail = buildTrainingMail(CLEAN, "a@corp.test", { link: "http://localhost:3100/c/TOKEN", report: "http://localhost:3100/c/TOKEN/report" });
  check("差出人の表示名は管理者が書いた呼び方のまま（「（訓練）」は付けない）", mail.fromName === "情報システム担当", mail.fromName);
  check("本文の差し込み位置が訓練用リンクになる", mail.text.includes("http://localhost:3100/c/TOKEN\n") && !mail.text.includes(LINK_PLACEHOLDER));
  check("本文の末尾に報告の案内と報告用リンクが必ず付く", mail.text.includes("このメールが不審だと思ったら") && mail.text.includes("報告する：http://localhost:3100/c/TOKEN/report") && mail.text.includes("内線1234"));
  check("HTML にも報告用リンクがある", mail.html.includes('href="http://localhost:3100/c/TOKEN/report"'));
  const { mailFrom } = await import("@/lib/email/send");
  check("送信元のアドレスは no-reply@e-and-n.co.jp のまま（表示名だけ変わる）", mailFrom({} as NodeJS.ProcessEnv, mail.fromName) === "情報システム担当 <no-reply@e-and-n.co.jp>");
  check("表示名に < > @ を入れてもアドレスは変わらない", mailFrom({} as NodeJS.ProcessEnv, 'x<evil@a.b>"') === "xevila.b <no-reply@e-and-n.co.jp>");

  {
    const { readFileSync } = await import("node:fs");
    const panel = readFileSync(join(root, "components", "admin", "phishing", "send-panel.tsx"), "utf8");
    check(
      "送信の確認画面に事前の周知のチェックがあり、チェックしないと「送信を確定する」を押せない",
      content.NOTICE_CONFIRM === "社員に、標的型メール訓練を実施することがある旨を事前に周知しましたか" &&
        panel.includes("{NOTICE_CONFIRM}") &&
        panel.includes("disabled={pending || !noticed}") &&
        panel.includes("noticeConfirmed: noticed"),
    );
  }

  console.log("\n■ AI の生成（模擬の応答。本物の API は呼ばない）");
  const ai = await import("@/lib/ai/phishing");
  const sys = ai.PHISHING_SYSTEM;
  check("プロンプト：実在の企業・ブランド・ロゴ・ドメインを使わない", /実在の企業・サービス・ブランド/.test(sys) && /ドメイン/.test(sys) && /ロゴ/.test(sys));
  check("プロンプト：認証情報や金銭をだまし取る文面にしない", /ID・パスワード・カード番号/.test(sys) && /金銭/.test(sys) && /にしない/.test(sys));
  check("プロンプト：気づく練習のための一般的な例にする", /気づいて報告する力/.test(sys) && /一般的な例/.test(sys));
  check("プロンプト：リンクは差し込み位置だけ", sys.includes(LINK_PLACEHOLDER));
  const prompt = ai.buildPhishingPrompt({ theme: "配送の不在通知", difficulty: "hard", senderKind: "public", companyName: "テスト株式会社" });
  check("依頼の文にテーマ・難易度・差出人の種類が入る", prompt.includes("配送の不在通知") && prompt.includes("難しい") && prompt.includes("公共サービス"));
  const json = (o: object) => JSON.stringify(o);
  const m = mockClient([
    json({ sender_name: "ヤマト運輸", subject: "お荷物のお届け", body: `不在のため持ち帰りました。\n${LINK_PLACEHOLDER}`, hints: ["a", "b"] }),
    json({ sender_name: "配送サービス お客様窓口", subject: "お荷物のお届けについて", body: `テスト株式会社 ご担当者様\n\n不在のため持ち帰りました。再配達はこちらから。\n${LINK_PLACEHOLDER}\n\n配送サービス`, hints: ["心当たりのない荷物", "急がせる言葉"] }),
  ]);
  const calls: { status: string }[] = [];
  const out = await ai.generatePhishingMail({ theme: "配送の不在通知", difficulty: "normal", senderKind: "public", companyName: "テスト株式会社" }, { client: m.client, onCall: (c) => calls.push(c) });
  check("実在の名前が入った出力は作り直し、2回目で決まりに合う文面になる", out.status === "succeeded" && out.attempts === 2 && out.draft?.senderName === "配送サービス お客様窓口");
  check("使用量の記録は2回（作り直し・成功）", calls.map((c) => c.status).join() === "invalid_output,succeeded");
  const m2 = mockClient([json({ sender_name: "x", subject: "x", body: "リンクなし", hints: [] }), json({ sender_name: "x", subject: "x", body: "リンクなし", hints: [] })]);
  const out2 = await ai.generatePhishingMail({ theme: "t", difficulty: "easy", senderKind: "internal", companyName: "c" }, { client: m2.client });
  check("2回とも決まりに合わなければ文面を返さない（手で入力を案内）", out2.status === "invalid_output" && out2.draft === null && /手で入力/.test(out2.error ?? ""));
  const est = ai.estimatePhishingCost("claude-opus-5-5");
  check("料金の見込み（1回）を出せる", !!est && est.usd > 0 && est.usd < 0.2, est ? `$${est.usd}・約${est.jpy}円` : "なし");

  // ------------------------------------------------------------------ DB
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
  const partner = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-phish-p', 'テスト用パートナー', 'テスト', true) returning id v");
  const other = await one("insert into partners (slug, display_name, brand_name, is_demo) values ('test-phish-q', '別のパートナー', '別', true) returning id v");
  const tenant = (p: string, slug: string) =>
    one(`insert into tenants (partner_id, slug, display_name, plan_code, status) values ($1, $2, $3, 'monitor', 'active') returning id v`, [p, slug, `${slug} 株式会社`]);
  const tA = await tenant(partner, "test-phish-a");
  const tB = await tenant(partner, "test-phish-b");
  const tZ = await tenant(other, "test-phish-z");
  const users = {
    owner: "00000000-0000-4000-8000-0000000000f1",
    adminA: "00000000-0000-4000-8000-0000000000f2",
    viewerA: "00000000-0000-4000-8000-0000000000f3",
    adminB: "00000000-0000-4000-8000-0000000000f4",
    ownerZ: "00000000-0000-4000-8000-0000000000f5",
  };
  for (const [k, id] of Object.entries(users)) await pg.query("insert into auth.users (id, name, email) values ($1, $2, $3)", [id, k, `${k}@phish.test`]);
  const mem = (user: string, scope: string, pid: string, tid: string | null, role: string) =>
    pg.query("insert into memberships (user_id, scope_type, partner_id, tenant_id, role, status) values ($1, $2, $3, $4, $5, 'active')", [user, scope, pid, tid, role]);
  await mem(users.owner, "partner", partner, null, "partner_owner");
  await mem(users.adminA, "tenant", partner, tA, "tenant_admin");
  await mem(users.viewerA, "tenant", partner, tA, "tenant_viewer");
  await mem(users.adminB, "tenant", partner, tB, "tenant_admin");
  await mem(users.ownerZ, "partner", other, null, "partner_owner");
  const member = (t: string, p: string, name: string, email: string | null, status = "active") =>
    one("insert into members (partner_id, tenant_id, name, email, department, status) values ($1, $2, $3, $4, '総務部', $5) returning id v", [p, t, name, email, status]);
  const gA = await one("insert into groups (partner_id, tenant_id, name) values ($1, $2, '全社員') returning id v", [partner, tA]);
  const a1 = await member(tA, partner, "受講 一郎", "ichiro@corp-a.test");
  const a2 = await member(tA, partner, "受講 二郎", "jiro@corp-a.test");
  const a3 = await member(tA, partner, "メールなし 三郎", null);
  const a4 = await member(tA, partner, "無効 四郎", "shiro@corp-a.test", "inactive");
  for (const mid of [a1, a2, a3, a4]) await pg.query("insert into group_members (partner_id, tenant_id, group_id, member_id) values ($1, $2, $3, $4)", [partner, tA, gA, mid]);
  const b1 = await member(tB, partner, "他社 花子", "hanako@corp-b.test");

  type Ctx = import("@/lib/dal/context").DalContext;
  const ten = (userId: string, tenantId: string, role = "tenant_admin"): Ctx => ({
    admin: { user: { id: userId, name: "x", email: "x@phish.test" }, role, session: { mode: "tenant", tenantId } } as unknown as Ctx["admin"],
    isOem: false,
    db: { userId, tenantId, partnerId: null },
  });
  const oem = (userId: string, partnerId: string): Ctx => ({
    admin: { user: { id: userId, name: "運営", email: "o@phish.test" }, role: "partner_owner", session: { mode: "oem" } } as unknown as Ctx["admin"],
    isOem: true,
    db: { userId, partnerId, tenantId: null },
  });
  const A = ten(users.adminA, tA);
  const AV = ten(users.viewerA, tA, "tenant_viewer");
  const B = ten(users.adminB, tB);
  const O = oem(users.owner, partner);
  const OZ = oem(users.ownerZ, other);

  const dal = await import("@/lib/dal/phishing");
  const { withDbContext } = await import("@/lib/db");

  console.log("\n■ 下書きの保存");
  const blocked = await dal.saveCampaign(A, { ...CLEAN, subject: "Amazon からのお知らせ" });
  check("実在の企業名がある文面は保存できない", !blocked.ok && /実在/.test(blocked.error));
  const viewerSave = await dal.saveCampaign(AV, CLEAN);
  check("閲覧のみの管理者は保存できない", !viewerSave.ok);
  const oemSave = await dal.saveCampaign(O, CLEAN);
  check("OEM は作れない（各社の管理者だけ）", !oemSave.ok);
  const saved = await dal.saveCampaign(A, CLEAN);
  check("A社の管理者は保存できる", saved.ok);
  const cid = saved.ok ? saved.id : "";
  const upd = await dal.saveCampaign(A, { ...CLEAN, title: "12月の訓練（改）" }, cid);
  check("下書きは直せる", upd.ok);
  check("B社の管理者には A社の訓練が見えない", (await dal.listCampaigns(B)).length === 0 && (await dal.getCampaign(B, cid)) === null);
  check("B社の管理者は A社の下書きを直せない・消せない", !(await dal.saveCampaign(B, CLEAN, cid)).ok && !(await dal.deleteCampaign(B, cid)).ok);
  check("OEM には訓練の中身が見えない", (await dal.listCampaigns(O)).length === 0 && (await dal.getCampaign(O, cid)) === null);

  console.log("\n■ 送信（模擬の送信。本物のメールは送らない）");
  const sentMsgs: { to: string; subject: string; text: string; fromName?: string }[] = [];
  const fakeSend: import("@/lib/dal/phishing").MailSender = async (msgs) => {
    sentMsgs.push(...msgs);
    return msgs.map((_, i) => ({ ok: true as const, id: `mock-${sentMsgs.length}-${i}` }));
  };
  const viewerSend = await dal.sendCampaign(AV, cid, { groupIds: [gA], memberIds: [], noticeConfirmed: true }, fakeSend);
  check("閲覧のみの管理者は送れない", !viewerSend.ok && sentMsgs.length === 0);
  const crossSend = await dal.sendCampaign(B, cid, { groupIds: [], memberIds: [b1], noticeConfirmed: true }, fakeSend);
  check("B社の管理者は A社の訓練を送れない", !crossSend.ok && sentMsgs.length === 0);
  // 他社の受講者を直接まぜても、DB の関数が断る
  let crossErr = "";
  try {
    await withDbContext(A.db, (tx) => tx.execute(sql`select * from app.phishing_prepare_send(${cid}, ${`{${a1},${b1}}`}::uuid[], ${`{${"a".repeat(64)},${"b".repeat(64)}}`}::text[], 100)`));
  } catch (e) {
    crossErr = (e as { cause?: { message?: string } })?.cause?.message ?? String(e);
  }
  check("他社の受講者を宛先にまぜると DB が断る", /送れない相手/.test(crossErr), crossErr.slice(0, 60));
  let directErr = false;
  try {
    await withDbContext(A.db, (tx) => tx.execute(sql`insert into public.phishing_targets (partner_id, tenant_id, campaign_id, member_id, token_hash, to_address) values (${partner}, ${tA}, ${cid}, ${a1}, ${"c".repeat(64)}, 'x@y.test')`));
  } catch {
    directErr = true;
  }
  check("宛先の表に直接は書けない（関数だけ）", directErr);
  const noNotice = await dal.sendCampaign(A, cid, { groupIds: [gA], memberIds: [], noticeConfirmed: false }, fakeSend);
  check("事前の周知の確認（チェック）がないと送れない", !noNotice.ok && /周知/.test(noNotice.error) && sentMsgs.length === 0);
  const res = await dal.sendCampaign(A, cid, { groupIds: [gA], memberIds: [b1], noticeConfirmed: true }, fakeSend);
  check("グループで選ぶと、有効でメールアドレスのある2人だけに送る（他社の人は見えないので入らない）", res.ok && res.sent === 2 && res.failed === 0 && res.skipped === 2, JSON.stringify(res));
  check("送ったのは自社の受講者のアドレスだけ", sentMsgs.map((x) => x.to).sort().join() === "ichiro@corp-a.test,jiro@corp-a.test");
  check("差出人の表示名は書いた呼び方のまま・本文に報告の案内", sentMsgs.every((x) => x.fromName === "情報システム担当" && x.text.includes("このメールが不審だと思ったら")));
  const urls = sentMsgs.map((x) => x.text.match(/http:\/\/localhost:3100\/c\/([A-Za-z0-9_-]{43})\n/)?.[1] ?? "");
  check("受講者ごとに別の訓練用リンク", urls.every((u) => u.length === 43) && new Set(urls).size === 2);
  const logs = await one<number>("select count(*)::int v from mail_logs where kind = 'phishing' and status = 'sent' and tenant_id = $1", [tA]);
  check("送信履歴（kind = phishing）に残り、1日の上限に数える", logs === 2);
  const again = await dal.sendCampaign(A, cid, { groupIds: [gA], memberIds: [], noticeConfirmed: true }, fakeSend);
  check("同じ訓練はもう一度送れない", !again.ok && sentMsgs.length === 2);
  check("送った後は直せない・消せない", !(await dal.saveCampaign(A, CLEAN, cid)).ok && !(await dal.deleteCampaign(A, cid)).ok);

  console.log("\n■ 訓練用リンク・報告用リンク（ログインなし）");
  // 送った順番は決まっていないので、宛先のアドレスで選ぶ
  const urlOf = (to: string) => urls[sentMsgs.findIndex((x) => x.to === to)];
  const u1 = urlOf("ichiro@corp-a.test");
  const u2 = urlOf("jiro@corp-a.test");
  check("形の違う鍵・知らない鍵は何も返さない", (await dal.openTraining("short", "click")) === null && (await dal.openTraining("A".repeat(43), "click")) === null);
  const view = await dal.openTraining(u1, "view");
  check("表示だけ（view）では記録しない", !!view && (await one<number>("select count(*)::int v from phishing_events where event_type = 'click'")) === 0);
  check("種明かしに使う中身だけを返す（受講者の名前・アドレスは返さない）", !!view && view.tenantName === "test-phish-a 株式会社" && !JSON.stringify(view).includes("ichiro") && !JSON.stringify(view).includes("一郎"));
  await dal.openTraining(u1, "click");
  await dal.openTraining(u1, "click");
  const t1 = (await pg.query<{ clicked_at: Date | null; click_count: number }>("select clicked_at, click_count from phishing_targets where to_address = 'ichiro@corp-a.test'")).rows[0];
  check("開いた日時を記録する（10秒以内に続けて開いた分は1回）", !!t1.clicked_at && t1.click_count === 1);
  await dal.openTraining(u2, "report_link");
  const t2 = (await pg.query<{ clicked_at: Date | null; report_link_at: Date | null }>("select clicked_at, report_link_at from phishing_targets where to_address = 'jiro@corp-a.test'")).rows[0];
  check("報告用リンクを押した人を記録する（開いたことにはしない）", !!t2.report_link_at && t2.clicked_at === null);

  console.log("\n■ 結果と報告済みの記録");
  const detail = await dal.getCampaign(A, cid);
  const s = detail?.campaign;
  check("集計：送信2・開いた1・報告1", s?.sent === 2 && s.clicked === 1 && s.reported === 1, JSON.stringify({ sent: s?.sent, clicked: s?.clicked, reported: s?.reported }));
  const target1 = detail!.targets.find((t) => t.name === "受講 一郎")!;
  check("閲覧のみの管理者は結果を見られる", (await dal.getCampaign(AV, cid))?.targets.length === 2);
  check("閲覧のみの管理者は報告済みにできない", !(await dal.setReported(AV, target1.id, true)).ok);
  check("B社の管理者は A社の宛先を報告済みにできない", !(await dal.setReported(B, target1.id, true)).ok);
  const mk = await dal.setReported(A, target1.id, true);
  check("A社の管理者は報告済みにできる", mk.ok && !!mk.reportedAt);
  check("報告数に入る（報告2）", (await dal.getCampaign(A, cid))?.campaign.reported === 2);
  const un = await dal.setReported(A, target1.id, false);
  check("報告済みを取り消せる", un.ok && un.reportedAt === null && (await dal.getCampaign(A, cid))?.campaign.reported === 1);
  const evs = await one<string>("select string_agg(event_type, ',' order by occurred_at, event_type) v from phishing_events where target_id = $1", [target1.id]);
  check("記録は追記で残る（送った・開いた・報告済み・取り消し）", evs === "sent,click,report_marked,report_unmarked", evs);
  let mutate = false;
  try {
    await pg.query("update phishing_events set event_type = 'click'");
  } catch {
    mutate = true;
  }
  check("記録は変えられない（所有者でも）", mutate);

  console.log("\n■ OEM の集計（会社ごと・個人は出さない）");
  const agg1 = await dal.phishingByTenant(O);
  const rowA = agg1.find((r) => r.tenantId === tA);
  check("送った人数が5人未満の会社は数を出さない", !!rowA && rowA.campaigns === 1 && rowA.sent === null && rowA.clicked === null);
  let oemTargets = -1;
  await withDbContext(O.db, async (tx) => {
    oemTargets = (await tx.execute(sql`select count(*)::int n from public.phishing_targets`)).rows.length ? Number(((await tx.execute<{ n: number }>(sql`select count(*)::int n from public.phishing_targets`)).rows[0]).n) : 0;
  });
  check("OEM は宛先（受講者個人）の表を読めない", oemTargets === 0);
  // 5人以上に送った訓練を足す
  const more = [];
  for (let i = 0; i < 4; i++) more.push(await member(tA, partner, `追加 ${i}`, `add${i}@corp-a.test`));
  const c2 = await dal.saveCampaign(A, { ...CLEAN, title: "2回目" });
  const r2 = c2.ok ? await dal.sendCampaign(A, c2.id, { groupIds: [], memberIds: [a1, a2, ...more], noticeConfirmed: true }, fakeSend) : null;
  check("一人ずつ選んで送れる（6人）", !!r2 && r2.ok && r2.sent === 6);
  const rowA2 = (await dal.phishingByTenant(O)).find((r) => r.tenantId === tA);
  check("5人以上なら会社の合計を出す（送信8・開いた1・報告1）", rowA2?.sent === 8 && rowA2.clicked === 1 && rowA2.reported === 1, JSON.stringify(rowA2));
  check("別のパートナーの OEM には A社が出ない", !(await dal.phishingByTenant(OZ)).some((r) => r.tenantId === tA));
  check("会社の管理者は OEM の集計を使えない", (await dal.phishingByTenant(A)).length === 0);

  console.log("\n■ プランと AI の生成の回数");
  check("モニターのプランは使える（AI の生成を始められる）", (await dal.phishingAiDenied(A, { monthly: 50, burst: 5, burstMinutes: 10 })) === null);
  check("閲覧のみの管理者は AI で作れない", (await dal.phishingAiDenied(AV, { monthly: 50, burst: 5, burstMinutes: 10 })) !== null);
  await pg.query("insert into plans (code, name) values ('nophish', '訓練なし')");
  await pg.query("update tenants set plan_code = 'nophish' where id = $1", [tB]);
  const planDenied = await dal.saveCampaign(B, CLEAN);
  check("プランで使えない会社は訓練を作れない", !planDenied.ok && /プラン/.test(planDenied.error), planDenied.ok ? "" : planDenied.error);
  check("プランで使えない会社は AI でも作れない", /プラン/.test((await dal.phishingAiDenied(B, { monthly: 50, burst: 5, burstMinutes: 10 })) ?? ""));
  const { recordAiCalls } = await import("@/lib/dal/ai-usage");
  const { failedCall } = await import("@/lib/ai/usage");
  await recordAiCalls(A, "phishing_mail", null, [failedCall({ attempt: 1, requestedModel: "claude-opus-5-5", errorCode: "x", durationMs: 1 })]);
  check("訓練メールの AI の使用量を記録できる", (await one<number>("select count(*)::int v from ai_api_calls where feature = 'phishing_mail'")) === 1);
  check("月の上限に達したら AI で作れない", /上限/.test((await dal.phishingAiDenied(A, { monthly: 1, burst: 5, burstMinutes: 10 })) ?? ""));

  console.log(failures === 0 ? "\nすべて成功" : `\n${failures} 件失敗`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
