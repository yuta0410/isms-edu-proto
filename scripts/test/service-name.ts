/**
 * サービス名（情報セキュリティ教育ツール）の確認（DB・メール・外部のサービスにつながない）：npm run test:service-name
 * - 名前は lib/brand.json の1か所。画面・<title>・メール・証跡 PDF・操作マニュアル動画の道具がそこから読む
 * - メールの差出人の表示名・件名・本文（実際には送らず、文面を作って確かめる）
 * - 証跡 PDF の作成者（Creator・Producer）
 * - 旧名（ISMS教育ツール・ISMS 教育資料管理ツール・ISMSアカデミー）が、変えないと決めた所のほかに残っていない
 * - DB の表示名を直すスクリプトの対応表
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import brand from "@/lib/brand.json";
import { MAIL_SUBJECT_PREFIX, OPERATOR_LABEL, SERVICE_DESCRIPTION, SERVICE_NAME } from "@/lib/brand";
import { mailFrom } from "@/lib/email/send";
import { invitationMail, learnerLinkMail, passwordResetMail, testMail } from "@/lib/email/templates";
import type { EvidenceSnapshot } from "@/lib/evidence-types";
import { renderEvidencePdf } from "@/lib/export/evidence-pdf";

let failures = 0;
const check = (label: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`  ${cond ? "✔" : "✘"} ${label}${detail ? `（${detail}）` : ""}`);
};
const OLD = /ISMS\s*教育(資料管理)?ツール|ISMSアカデミー/;
const NAME = "情報セキュリティ教育ツール";

async function main() {
  console.log("\n■ 名前の1か所（lib/brand.json）");
  check(`サービス名は「${NAME}」`, SERVICE_NAME === NAME && brand.service_name === NAME);
  check("説明は ISMS 専用に見えない（ISMS・SCS・ISO を並べる）", /ISMS/.test(SERVICE_DESCRIPTION) && /SCS/.test(SERVICE_DESCRIPTION) && /ISO/.test(SERVICE_DESCRIPTION));
  check("件名の頭・招待の差出人", MAIL_SUBJECT_PREFIX === `【${NAME}】` && OPERATOR_LABEL === `${NAME} 運営事務局`);

  console.log("\n■ メール（送らずに文面だけ作る）");
  check("差出人の表示名：設定がなければサービス名", mailFrom({} as NodeJS.ProcessEnv) === `${NAME} <no-reply@e-and-n.co.jp>`, mailFrom({} as NodeJS.ProcessEnv));
  check("差出人の表示名：MAIL_FROM_NAME があればそれを使う", mailFrom({ MAIL_FROM_NAME: "別名" } as unknown as NodeJS.ProcessEnv).startsWith("別名 <"));
  const mails = [
    ["パスワード再設定", passwordResetMail("a@example.test", "https://example.test/r")],
    ["管理者の招待", invitationMail("a@example.test", { tenantName: "テスト株式会社", inviterLabel: OPERATOR_LABEL, url: "https://example.test/i", expiresHours: 72 })],
    ["送信テスト", testMail("a@example.test", "2026-12-06 10:00")],
    ["受講リンク", learnerLinkMail("a@example.test", { memberName: "山田", tenantName: "テスト株式会社", url: "https://example.test/l", expiresAt: "2026-12-31" })],
  ] as const;
  for (const [label, m] of mails) {
    const all = `${m.subject}\n${m.text}\n${m.html}`;
    check(`${label}：件名は【${NAME}】で始まり、旧名がない`, m.subject.startsWith(`【${NAME}】`) && !OLD.test(all), m.subject);
  }
  check("招待の本文に「情報セキュリティ教育ツール 運営事務局 から」", mails[1][1].text.includes(`${NAME} 運営事務局 から`));
  check("送信テストの本文にサービス名", mails[2][1].text.includes(`${NAME}からのテストメールです。`));

  console.log("\n■ 証跡 PDF");
  const snap: EvidenceSnapshot = {
    format: 1, report_no: "EV-TEST-0001", title: "情報セキュリティ教育 実施記録", company: "テスト株式会社",
    issued_at: "2026-12-06T01:00:00.000Z", issued_by: "確認用", period_label: "2026-12-01〜2026-12-06",
    filter_labels: { course: "すべて", group: "すべて" }, pass_rate: 80, verify_url: "https://example.test/verify/x",
    summary: { targets: 1, completed: 1, passed: 1, avg_score: 90, avg_study_minutes: 10 },
    courses: [], deliveries: [], learners: [],
  };
  const pdf = Buffer.from(await renderEvidencePdf(snap));
  const utf16 = (s: string) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(s, "utf16le").swap16()]);
  const hasMeta = (s: string) => pdf.includes(utf16(s)) || pdf.toString("latin1").includes(utf16(s).toString("hex").toUpperCase()) || pdf.toString("latin1").includes(utf16(s).toString("hex"));
  check("PDF の作成者（Creator・Producer）がサービス名", hasMeta(NAME), `${pdf.length} バイト`);
  check("PDF の作成者に旧名がない", !hasMeta("ISMS 教育資料管理ツール"));
  const pdfSrc = readFileSync("lib/export/evidence-pdf.ts", "utf8");
  check("PDF の表紙の見出しもサービス名（コード）", pdfSrc.includes("w.text(SERVICE_NAME, M") && !OLD.test(pdfSrc));

  console.log("\n■ 画面・設定のコード");
  const uses = (file: string, s: string) => readFileSync(file, "utf8").includes(s);
  check("<title>・説明", uses("app/layout.tsx", "title: SERVICE_NAME") && uses("app/layout.tsx", "description: SERVICE_DESCRIPTION"));
  check("受講画面の <title>", uses("app/learn/layout.tsx", "`受講画面｜${SERVICE_NAME}`"));
  check("ログイン画面の見出し", uses("components/login-form.tsx", "{SERVICE_NAME} ログイン"));
  check("受講者のログイン画面など（ログイン前の枠）にサービス名", uses("components/auth-card.tsx", 'data-testid="service-name"'));
  check("認証の appName", uses("lib/auth.ts", "appName: SERVICE_NAME"));
  check("操作マニュアル動画の道具も同じ JSON を読む", uses("manual/lib/overlay.mjs", "lib/brand.json") && uses("manual/lib/join.mjs", "lib/brand.json"));
  check("AI のプロンプトは ISMS 専用に見えない（プライバシーマーク・SCS も）", /プライバシーマーク/.test(readFileSync("lib/ai/prompts/system.ts", "utf8")) && /SCS/.test(readFileSync("lib/ai/prompts/system.ts", "utf8")));

  console.log("\n■ 旧名の残り（git で管理しているファイル）");
  // 変えないと決めた所：作業の記録（IMPLEMENTATION_TASKS.md）・適用済みのマイグレーションの注釈・設計書の「旧名：」・旧名を直すスクリプトとこのテスト
  const KEEP = ["IMPLEMENTATION_TASKS.md", "db/migrations/0000_initial_schema.sql", "FUTURE_ENHANCEMENTS.md", "SAAS_ARCHITECTURE_DESIGN.md", "scripts/ops/rename-service.ts", "scripts/test/service-name.ts"];
  let out = "";
  try {
    out = execFileSync("git", ["grep", "-I", "-n", "-E", "ISMS ?教育(資料管理)?ツール|ISMSアカデミー"], { encoding: "utf8" });
  } catch {
    out = ""; // 見つからないと git grep は 1 で終わる
  }
  const left = out.split("\n").filter(Boolean).filter((l) => !KEEP.some((k) => l.startsWith(`${k}:`)));
  const keptOk = out.split("\n").filter((l) => l.startsWith("FUTURE_ENHANCEMENTS.md:") || l.startsWith("SAAS_ARCHITECTURE_DESIGN.md:")).every((l) => l.includes("旧名："));
  check("変えないと決めた所のほかに旧名がない", left.length === 0, left.slice(0, 5).join(" / ") || "0 件");
  check("設計書に残るのは「（旧名：…）」の注記だけ", keptOk);

  console.log("\n■ DB の表示名を直すスクリプト（scripts/ops/rename-service.ts）");
  const rename = readFileSync("scripts/ops/rename-service.ts", "utf8");
  check("旧名「ISMS教育ツール」をサービス名へ・完全一致だけ・確認だけが既定", rename.includes("ISMS教育ツール: SERVICE_NAME") && rename.includes("brand_name = any(") && rename.includes('readArgs().execute === true'));

  console.log(failures === 0 ? "\nすべて成功" : `\n${failures} 件失敗`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
