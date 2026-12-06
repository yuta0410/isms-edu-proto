/**
 * 会社のデータをすべて削除する（モニター終了時の運営の手順。docs/operations.md「モニター終了時のデータ削除」）。
 *
 *   npm run ops:tenant:purge -- --tenant <slug> [--partner <パートナー>]                     … 件数を見るだけ（何も消さない）
 *   npm run ops:tenant:purge -- --tenant <slug> --rehearse                                  … 実際に消してから取り消す（リハーサル）
 *   npm run ops:tenant:purge -- --tenant <slug> --execute --confirm <slug>                  … 削除する（元に戻せない）
 *
 * 受講の記録・証跡・監査ログ・送信履歴・AI の記録・承認済みの教材は、アプリからも DB の所有者からも
 * 消せないよう保護している（トリガー）。このスクリプトは1つのトランザクションの中でだけ保護を外し、
 * 消し終えたら同じトランザクションの中で元に戻す。途中で失敗したら全体が取り消され、保護も元のまま。
 * 実行中は対象の表がロックされ、他の処理は終わるまで待つ（数秒）。
 *
 * 削除するもの：その会社の全データ（受講者・グループ・社内規定・教材・配信・受講の記録・証跡の記録・
 * 送信履歴・監査ログ・AI の記録・受講リンク・動画の記録）、その会社にだけ所属する管理者のアカウント、会社そのもの、
 * R2 に保存した証跡 PDF と動画（会社の動画・自社版の教材の動画）。ほかの会社にも所属するアカウントは残す（所属だけ消す）。
 *
 * 本契約（status = active）の会社は消さない（取り違え防止）。本契約の会社を消すときは、先に DB で
 * 状態を offboarding にしてから実行する。ログに個人情報は出さない（件数と ID だけ）。
 */
import type { Client } from "pg";

import { deleteObject, listObjects, r2Config } from "@/lib/storage/r2";

import { connectOwner, readArgs, tenantBySlug } from "./_ops";

/** 一時的に外す保護（表, トリガー名）。名前が DB にないときは止める（保護の追加・改名に気づくため） */
const GUARDS: [string, string][] = [
  ["public.learning_events", "learning_events_append_only"],
  ["public.audit_events", "audit_events_append_only"],
  ["public.evidence_reports", "evidence_reports_no_delete"],
  ["public.evidence_reports", "evidence_reports_guard"],
  ["public.mail_logs", "mail_logs_append_only"],
  ["public.ai_api_calls", "ai_api_calls_append_only"],
  ["public.render_job_events", "render_job_events_append_only"],
  ["public.render_jobs", "render_jobs_append_only"],
  ["public.tenant_course_approvals", "tenant_course_approvals_append_only"],
  ["public.ai_generations", "ai_generations_guard"],
  ["public.course_versions", "course_versions_guard"],
  ["public.slides", "slides_content_guard"],
  ["public.quizzes", "quizzes_content_guard"],
];

/** 消す順番（子 → 親）。$1 = 会社の ID */
const STEPS: [string, string][] = [
  ["監査ログ", "delete from public.audit_events where tenant_id = $1"],
  [
    "受講の記録（学習ログ）",
    "delete from public.learning_events where tenant_id = $1",
  ],
  [
    "証跡の発行記録",
    "delete from public.evidence_reports where tenant_id = $1",
  ],
  ["送信履歴", "delete from public.mail_logs where tenant_id = $1"],
  ["標準教材の承認の記録", "delete from public.tenant_course_approvals where tenant_id = $1"],
  [
    "Claude API の使用量",
    `delete from public.ai_api_calls where tenant_id = $1
        or generation_id in (select id from public.ai_generations where tenant_id = $1
          or course_version_id in (select id from public.course_versions where tenant_id = $1)
          or policy_id in (select id from public.policies where tenant_id = $1))`,
  ],
  [
    "AI の記録",
    `delete from public.ai_generations where tenant_id = $1
        or course_version_id in (select id from public.course_versions where tenant_id = $1)
        or policy_id in (select id from public.policies where tenant_id = $1)`,
  ],
  [
    "受講者のログイン状態",
    "delete from public.learner_sessions where tenant_id = $1",
  ],
  ["受講リンク", "delete from public.learner_link_tokens where tenant_id = $1"],
  ["受講の状況", "delete from public.enrollments where tenant_id = $1"],
  [
    "動画の書き出しの状態",
    `delete from public.render_job_events where tenant_id = $1
        or job_id in (select id from public.render_jobs where course_version_id in (select id from public.course_versions where tenant_id = $1))`,
  ],
  [
    "動画の書き出しの依頼",
    "delete from public.render_jobs where tenant_id = $1 or course_version_id in (select id from public.course_versions where tenant_id = $1)",
  ],
  [
    "動画の記録",
    "delete from public.course_videos where tenant_id = $1 or course_version_id in (select id from public.course_versions where tenant_id = $1)",
  ],
  [
    "配信の対象グループ",
    "delete from public.delivery_targets where tenant_id = $1",
  ],
  ["配信", "delete from public.deliveries where tenant_id = $1"],
  ["教材（コース）", "delete from public.courses where tenant_id = $1"],
  [
    "教材の版（残り）",
    "delete from public.course_versions where tenant_id = $1",
  ],
  ["スライド（残り）", "delete from public.slides where tenant_id = $1"],
  ["確認テスト（残り）", "delete from public.quizzes where tenant_id = $1"],
  ["社内規定のルール", "delete from public.policy_rules where tenant_id = $1"],
  ["社内規定", "delete from public.policies where tenant_id = $1"],
  ["グループの所属", "delete from public.group_members where tenant_id = $1"],
  ["グループ", "delete from public.groups where tenant_id = $1"],
  ["受講者", "delete from public.members where tenant_id = $1"],
];

/** 件数の確認用（STEPS と同じ範囲） */
const COUNT_TABLES = [
  "audit_events",
  "learning_events",
  "evidence_reports",
  "mail_logs",
  "tenant_course_approvals",
  "ai_generations",
  "learner_sessions",
  "learner_link_tokens",
  "enrollments",
  "render_job_events",
  "render_jobs",
  "course_videos",
  "delivery_targets",
  "deliveries",
  "courses",
  "course_versions",
  "slides",
  "quizzes",
  "policy_rules",
  "policies",
  "group_members",
  "groups",
  "members",
  "memberships",
];

async function counts(
  db: Client,
  tenantId: string,
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of COUNT_TABLES) {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int n from public.${t} where tenant_id = $1`,
      [tenantId],
    );
    out[t] = rows[0].n;
  }
  return out;
}

/** この会社にだけ所属し、ほかの会社の受講者でもないアカウント（会社と一緒に消す） */
async function soleUsers(db: Client, tenantId: string): Promise<string[]> {
  const { rows } = await db.query<{ user_id: string }>(
    `select distinct m.user_id from public.memberships m
      where m.tenant_id = $1
        and not exists (select 1 from public.memberships o where o.user_id = m.user_id and o.tenant_id is distinct from $1)
        and not exists (select 1 from public.members x where x.user_id = m.user_id and x.tenant_id <> $1)`,
    [tenantId],
  );
  return rows.map((r) => r.user_id);
}

async function assertGuardsExist(db: Client) {
  const { rows } = await db.query<{ tgname: string; tgenabled: string }>(
    "select tgname, tgenabled from pg_trigger where not tgisinternal and tgname = any($1)",
    [GUARDS.map((g) => g[1])],
  );
  const found = new Map(rows.map((r) => [r.tgname, r.tgenabled]));
  const missing = GUARDS.filter(([, name]) => !found.has(name)).map(
    ([, n]) => n,
  );
  if (missing.length)
    throw new Error(
      `保護のトリガーが見つかりません：${missing.join("、")}（スクリプトを DB に合わせて直してから実行）`,
    );
  const disabled = GUARDS.filter(([, name]) => found.get(name) === "D").map(
    ([, n]) => n,
  );
  if (disabled.length)
    throw new Error(
      `保護が外れたままのトリガーがあります：${disabled.join("、")}（先に原因を調べる）`,
    );
}

async function main() {
  const args = readArgs();
  const slug = typeof args.tenant === "string" ? args.tenant : "";
  if (!slug)
    throw new Error(
      "使い方：npm run ops:tenant:purge -- --tenant <slug> [--partner <パートナー>] [--rehearse | --execute --confirm <slug>]",
    );
  const execute = args.execute === true;
  const rehearse = args.rehearse === true;
  if (execute && rehearse)
    throw new Error("--execute と --rehearse は一緒に使えません");
  if (execute && args.confirm !== slug)
    throw new Error(
      `削除するには --confirm ${slug} を付けてください（取り違え防止）`,
    );

  const db = await connectOwner();
  try {
    const tenant = await tenantBySlug(
      db,
      slug,
      typeof args.partner === "string" ? args.partner : undefined,
    );
    const { rows: t } = await db.query<{ status: string }>(
      "select status from public.tenants where id = $1",
      [tenant.id],
    );
    console.log(
      `対象：${tenant.name}（${slug}、ID ${tenant.id}、状態 ${t[0].status}）`,
    );
    if (t[0].status === "active") {
      throw new Error(
        "本契約（active）の会社は消しません。消す場合は、先に tenants.status を offboarding にしてください",
      );
    }

    const before = await counts(db, tenant.id);
    const users = await soleUsers(db, tenant.id);
    const { rows: files } = await db.query<{ key: string }>(
      // R2 の保存場所は lib/dal/evidence.ts の evidenceObjectKey と同じ形（evidence/<会社>/<証跡>.pdf）
      "select 'evidence/' || tenant_id || '/' || id || '.pdf' as key from public.evidence_reports where tenant_id = $1",
      [tenant.id],
    );
    const { rows: videoFiles } = await db.query<{ key: string }>(
      // 動画（MP4 と表紙）。保存場所は scripts/ops/upload-video.ts と同じ（videos/<会社>/<版>/<sha256>.mp4）
      `select k as key from public.course_videos v
          cross join lateral (values (v.storage_path), (v.poster_path)) as x(k)
        where k is not null
          and (v.tenant_id = $1 or v.course_version_id in (select id from public.course_versions where tenant_id = $1))`,
      [tenant.id],
    );
    files.push(...videoFiles);
    console.log("件数：", JSON.stringify(before));
    console.log(
      `一緒に消すアカウント：${users.length} 件、R2 の証跡 PDF と動画（あれば）：${files.length} 件`,
    );
    if (!execute && !rehearse) {
      console.log(
        "確認だけです（何も消していません）。リハーサルは --rehearse、削除は --execute --confirm <slug>",
      );
      return;
    }

    await assertGuardsExist(db);
    const deleted: Record<string, number> = {};
    await db.query("begin");
    try {
      for (const [table, name] of GUARDS)
        await db.query(`alter table ${table} disable trigger ${name}`);
      for (const [label, q] of STEPS)
        deleted[label] = (await db.query(q, [tenant.id])).rowCount ?? 0;
      deleted["所属"] =
        (
          await db.query(
            "delete from public.memberships where tenant_id = $1",
            [tenant.id],
          )
        ).rowCount ?? 0;
      if (users.length) {
        // パスワード設定・再設定のリンク（value = ユーザー ID）も消す
        await db.query(
          "delete from auth.verifications where value = any($1::text[])",
          [users],
        );
        deleted["アカウント"] =
          (
            await db.query(
              "delete from auth.users where id = any($1::uuid[])",
              [users],
            )
          ).rowCount ?? 0;
      }
      deleted["会社"] =
        (
          await db.query("delete from public.tenants where id = $1", [
            tenant.id,
          ])
        ).rowCount ?? 0;
      for (const [table, name] of GUARDS)
        await db.query(`alter table ${table} enable trigger ${name}`);

      // 残っていないこと・保護が戻ったことを、確定の前に確かめる
      const after = await counts(db, tenant.id);
      const left = Object.entries(after).filter(([, n]) => n > 0);
      if (left.length)
        throw new Error(
          `消し残しがあります：${JSON.stringify(Object.fromEntries(left))}`,
        );
      const { rows: off } = await db.query<{ n: number }>(
        "select count(*)::int n from pg_trigger where tgname = any($1) and tgenabled = 'D'",
        [GUARDS.map((g) => g[1])],
      );
      if (off[0].n > 0) throw new Error("保護が戻っていません");

      if (rehearse) {
        await db.query("rollback");
        console.log(
          "リハーサル：削除できることを確かめ、取り消しました（何も消えていません）：",
          JSON.stringify(deleted),
        );
        return;
      }
      await db.query("commit");
    } catch (e) {
      await db.query("rollback").catch(() => undefined);
      throw e;
    }
    console.log("削除しました：", JSON.stringify(deleted));

    // R2 の証跡 PDF と動画（DB を確定した後。失敗したものは手で消すため一覧を出す。ファイル名に個人情報は入っていない）
    // 動画は差し替えた古いファイルも残っているので、会社の動画の場所（videos/<会社>/）をまとめて消す
    if (r2Config()) {
      const known = new Set(files.map((f) => f.key));
      for (const o of await listObjects(`videos/${tenant.id}/`)) if (!known.has(o.key)) files.push({ key: o.key });
    }
    if (files.length) {
      if (!r2Config()) {
        console.log(
          "R2 の設定がないため、次のファイルは R2 の管理画面で消してください：",
        );
        for (const f of files) console.log(`  ${f.key}`);
      } else {
        const failed: string[] = [];
        for (const f of files)
          await deleteObject(f.key).catch(() => failed.push(f.key));
        console.log(`R2 の証跡 PDF と動画：${files.length - failed.length} 件を削除`);
        if (failed.length) {
          console.log("消せなかったファイル（R2 の管理画面で消す）：");
          for (const k of failed) console.log(`  ${k}`);
        }
      }
    }
    console.log(
      "会社への報告：削除した日時と、上の件数（会社・受講者・受講の記録などの件数）をメールで伝える",
    );
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
