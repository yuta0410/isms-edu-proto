# モニター期間に測る指標（案）

モニター期間で確かめたいのは「教育の実施から証跡づくりまでを、各社の管理者が少ない手間で回せるか」と「その証跡が審査で使えるか」。指標を、**今の DB から出せるもの**と、**出すには追加の記録や聞き取りが必要なもの**に分ける。

- 数値は会社ごとに出し、会社をまたいだ比較は社名を伏せて行う
- 受講者の氏名・メールアドレスは集計に出さない（人数・割合だけ）
- 集計は運営が DB の所有者ロールで読み取りだけを行う（下の SQL はすべて select）。`<会社>` は `(select id from public.tenants where slug = '<slug>')`

## A. 今の DB から出せるもの

| #   | 指標                                     | 何が分かるか                       | 元の表                                                                       |
| --- | ---------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------- |
| A1  | 受講率（修了した人 ÷ 配信の対象者）      | 教育が最後まで届いたか             | `enrollments`（`completed_at`）                                              |
| A2  | 期限内の修了率                           | 期限の設定とリマインドが効いたか   | `enrollments.completed_at` と `deliveries.due_on`                            |
| A3  | 合格率・平均の得点・受け直しの回数       | テストの難しさが合っているか       | `enrollments`（`passed`・`score_rate`・`attempt_count`）                     |
| A4  | 受講にかかった時間（中央値）             | 教材の長さが現場に合っているか     | `learning_events`（`course_start` から `course_complete` まで）              |
| A5  | リマインドの回数と、その後に修了した人数 | 手動・自動リマインドの効き目       | `mail_logs`（種類・送った日時）、`enrollments.completed_at`                  |
| A6  | メールが届かなかった件数                 | 宛先の登録の質・送信の問題         | `mail_logs.status`                                                           |
| A7  | 受講リンクが使われた割合                 | メールが読まれて開かれたか         | `learner_link_tokens`（`used_at`）                                           |
| A8  | 教材ごとの版の数（改訂の回数）           | 承認後に直す必要がどれだけ出たか   | `course_versions`（`version_no`）                                            |
| A9  | 下書きを作ってから承認までの時間         | 教材づくりにかかった日数           | `course_versions`（`created_at` → `approved_at`）                            |
| A10 | AI 生成の回数・成功率・時間・トークン数  | AI 生成の使われ方と費用の見積もり  | `ai_generations`                                                             |
| A11 | 社内規定の登録から有効化までの時間       | 社内規定の取り込みの手間           | `policies`（`uploaded_at` → `activated_at`）、`policy_rules`（確認した件数） |
| A12 | 証跡の発行回数・ダウンロード回数         | 証跡の機能が使われたか             | `evidence_reports`、`audit_events`（`evidence.download`）                    |
| A13 | 管理者のログイン回数・操作の回数         | 管理画面がどれだけ使われたか       | `audit_events`（`auth.login`・`delivery.create` など）                       |
| A14 | 分野ごとの不正解率                       | 弱点の分野（既にホーム画面にある） | `learning_events`（`quiz_answer`）、分野別の集計関数（T16）                  |

### 集計の例（開発用 DB の確認用の会社で動くことを確かめた）

```sql
-- A1・A2：配信ごとの受講率と期限内の修了率
select d.title, count(*) as targets, count(e.completed_at) as done,
       round(100.0 * count(e.completed_at) / nullif(count(*), 0), 1) as rate,
       round(100.0 * count(*) filter (where (e.completed_at at time zone 'Asia/Tokyo')::date <= d.due_on) / nullif(count(*), 0), 1) as on_time
  from public.deliveries d join public.enrollments e on e.delivery_id = d.id
 where d.tenant_id = <会社> group by d.id, d.title;

-- A3：合格率・平均の得点・受け直しの回数（修了した人）
select round(avg(score_rate)::numeric, 1) as avg_score,
       round(100.0 * avg(case when passed then 1 else 0 end), 1) as pass_rate,
       round(avg(attempt_count)::numeric, 2) as avg_attempts
  from public.enrollments where tenant_id = <会社> and completed_at is not null;

-- A4：受講にかかった時間の中央値（分）
select percentile_cont(0.5) within group (order by extract(epoch from (c.occurred_at - s.occurred_at)) / 60) as median_min
  from public.learning_events s
  join public.learning_events c on c.enrollment_id = s.enrollment_id and c.event_type = 'course_complete'
 where s.event_type = 'course_start' and s.tenant_id = <会社>;

-- A8・A9：教材ごとの版の数と、下書きから承認までの時間
select c.title, max(v.version_no) as versions,
       round(avg(extract(epoch from (v.approved_at - v.created_at)) / 3600)::numeric, 1) as avg_hours_to_approve
  from public.courses c join public.course_versions v on v.course_id = c.id
 where c.tenant_id = <会社> group by c.id, c.title;

-- A10：AI 生成の回数・時間・トークン数
select kind, status, count(*), round(avg(duration_ms) / 1000.0, 1) as avg_sec,
       sum(input_tokens) as input_tokens, sum(output_tokens) as output_tokens
  from public.ai_generations where tenant_id = <会社> group by kind, status;

-- A7：受講リンクが使われた割合
select count(*) filter (where used_at is not null) as used, count(*) as issued
  from public.learner_link_tokens where tenant_id = <会社>;
```

- A4 は、同じ受講で何度も開き直した人は時間が長く出るため、平均ではなく中央値を使う
- A9 は、版を作った時刻から承認までの時間で、実際に作業した時間ではない（下の B1 を参照）

## B. 出すには追加の記録や聞き取りが必要なもの

| #   | 指標                                         | 今の DB で足りない点                                                             | 必要なこと                                                                                                                                                 |
| --- | -------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | **管理者の作業時間**（従来との比較）         | ログインと主な操作の時刻はあるが、画面を見ていた時間・考えていた時間は分からない | モニター開始時と終了時の聞き取り（従来の教育1回あたりの作業時間と、このツールでの作業時間）。目安として、監査ログの1日の最初と最後の操作の間隔を補助に使う |
| B2  | **審査での使用可否**                         | 審査は外部の出来事なので、システムには記録できない                               | 審査の後に聞き取り（証跡を提出したか、審査員の反応、追加で求められた資料）。審査の予定日を各社から聞いておく                                               |
| B3  | 教材の下書きの編集回数・どこを直したか       | 下書きの保存は上書きで、保存の回数と直した箇所が残らない                         | 下書きを保存するたびに監査ログ（例：`course_version.save`、スライド数・変えた枚数だけ）を残す。表の追加はいらない                                          |
| B4  | 受講者の分かりやすさ・満足度                 | 受講者の感想を聞く仕組みがない                                                   | 修了画面に任意の一問（5段階）を足して `learning_events` に記録する、または各社の管理者経由のアンケート                                                     |
| B5  | 受講に使った機器（スマホ・PC の割合）        | 学習ログに機器の情報がない                                                       | 受講開始の記録に機器の種類（スマホ／タブレット／PC の3つだけ。ブラウザの詳しい情報は残さない）を足す                                                       |
| B6  | 管理者の操作のつまずき（どの画面で迷ったか） | 画面の閲覧の記録がない                                                           | 聞き取りで足りる見込み。必要なら画面ごとの閲覧回数だけを数える（個人は特定しない）                                                                         |
| B7  | 問い合わせの件数と内容                       | 問い合わせはメール・電話で受けるため、システムの外                               | 運営が問い合わせの記録表（日付・会社・内容の分類・解決までの日数）をつける                                                                                 |
| B8  | 受講案内のメールが開かれた割合               | メールの開封は記録していない                                                     | 開封の追跡（Resend の開封の記録）は受講者に知らせずに行うことになるため使わない。A7（リンクが使われた割合）で代える                                        |

## 進め方の案

1. モニター開始前：B1・B2 の聞き取りの質問を決め、開始時の聞き取り（従来の作業時間・審査の予定）を行う
2. モニター期間中：A の指標を月に1回集計する（会社ごと）。B3・B5 を入れるなら開始前に入れる（途中から入れると前半の数値がない）
3. モニター終了時：終了時の聞き取り（B1・B2・B4）と、A の指標の最終集計。結果を会社ごとにまとめて返す
