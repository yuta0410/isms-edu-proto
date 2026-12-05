# DBスキーマ（T01）

定義の本体は `db/migrations/0000_initial_schema.sql`。運用手順は `db/README.md`。

## ER図

```mermaid
erDiagram
    PARTNERS ||--o{ TENANTS : "契約"
    PARTNERS ||--o{ COURSES : "監修教材 (scope=partner)"
    TENANTS ||--o{ COURSES : "自社版教材 (scope=tenant)"
    COURSES ||--o{ COURSES : "系譜 source_course_id"
    COURSES ||--o{ COURSE_VERSIONS : "版"
    COURSE_VERSIONS ||--o{ SLIDES : "含む"
    COURSE_VERSIONS ||--o{ QUIZZES : "含む"
    TENANTS ||--o{ POLICIES : "社内規定PDF"
    POLICIES ||--o{ POLICY_RULES : "抽出ルール"
    POLICIES |o--o{ COURSE_VERSIONS : "反映 applied_policy_id"
    TENANTS ||--o{ MEMBERS : "受講者"
    TENANTS ||--o{ GROUPS : "グループ"
    GROUPS ||--o{ GROUP_MEMBERS : ""
    MEMBERS ||--o{ GROUP_MEMBERS : ""
    TENANTS ||--o{ DELIVERIES : "配信"
    COURSE_VERSIONS ||--o{ DELIVERIES : "承認済みの版だけ"
    DELIVERIES ||--o{ DELIVERY_TARGETS : "対象グループ"
    GROUPS ||--o{ DELIVERY_TARGETS : ""
    DELIVERIES ||--o{ ENROLLMENTS : "受講割当"
    MEMBERS ||--o{ ENROLLMENTS : ""
    ENROLLMENTS ||--o{ LEARNING_EVENTS : "学習ログ（追記専用）"
    TENANTS ||--o{ EVIDENCE_REPORTS : "証跡"
    TENANTS ||--o{ AUDIT_EVENTS : "監査ログ（追記専用）"
    AUTH_USERS ||--o{ AUTH_SESSIONS : "Better Auth"
    AUTH_USERS ||--o{ AUTH_ACCOUNTS : "Better Auth（パスワード）"
    AUTH_USERS ||--o{ MEMBERSHIPS : "管理者の所属と役割"
    MEMBERSHIPS }o--o| PARTNERS : ""
    MEMBERSHIPS }o--o| TENANTS : ""
    AUTH_USERS |o--o{ MEMBERS : "管理者が受講者を兼ねる場合"
```

## 設計書 §4.4 との照合

| 設計書 §4.4 | このスキーマ | 理由 |
| --- | --- | --- |
| PARTNERS / TENANTS | `partners` / `tenants` | 同じ。`tenants` に契約・審査予定・合格基準（`pass_rate`）を持たせた |
| STANDARD_COURSES / PARTNER_COURSES / COURSES | `courses` 1表（`scope` = standard / partner / tenant） | 3表に分けると版・スライド・配信の参照先が3通りになるため。`scope` と ID の組み合わせは CHECK 制約で固定 |
| COURSE_VERSIONS | `course_versions` ＋ `slides` / `quizzes` | 同じ。版ごとにスライドとクイズを持つ（改訂しても旧版の記録が残る） |
| POLICY_DOCUMENTS / LOCAL_RULES | `policies` / `policy_rules` | 名前のみ変更（タスク一覧の表名に合わせた） |
| LEARNERS | `members` ＋ `groups` / `group_members` | 名前のみ変更。グループ（全社員・新入社員・管理職＋任意）を表にした |
| DELIVERIES / ENROLLMENTS | `deliveries` / `delivery_targets` / `enrollments` | 配信先グループを `delivery_targets` に分けた |
| SLIDE_VIEW_LOGS / QUIZ_ATTEMPTS | `learning_events`（1表・追記専用） | スライド閲覧・回答・修了・動画の視聴を同じ形で記録する。集計結果は `enrollments` に持つ |
| EVIDENCE_REPORTS | `evidence_reports` | 同じ（スナップショット・SHA-256・検証用トークン） |
| USERS / MEMBERSHIPS | `auth.users`（Better Auth）/ `memberships` | 管理者のみ。受講者は `members` で表し、T06 のマジックリンクで認証する |
| — | `audit_events` | 設計書 §4.7 L6 の監査ログ（追記専用） |
| — | `auth.rate_limits` | T23。ログインなどの回数制限（Better Auth の rateLimit を DB に保存。`db/migrations/0012_auth_rate_limits.sql`）。接続元の IP＋API ごとの回数と最後の時刻だけ。古い行は自動で消える |
| — | `learner_link_tokens` / `learner_sessions` | T06。受講者の個別ログインリンクとログイン状態（`db/migrations/0002_learner_auth.sql`）。鍵はハッシュ値だけを保存し、アプリからは関数経由でだけ使う |
| PARTNER_BRANDING | 作らない | ホワイトラベルは後回し（P2）。当面は `partners.brand_name` のみ |
| AUDIT_ACCESS_SESSIONS | 作らない | 監査対応モードは後回し（P2） |
| OPPORTUNITIES | 作らない | 提案パイプラインは後回し（P2）。当面は `constants/accounts.ts` のまま |

設計書 §4.7 の「JWT カスタムクレーム（Supabase）」は、「トランザクションごとの `set_config` ＋ `app.current_*()`」に置き換えた（DB を Neon に変更したため）。

## DBで守っていること

- テナントの表は `(partner_id, tenant_id)` → `tenants(partner_id, id)` の複合外部キーを持ち、別テナントの受講者・配信・グループを参照できない
- 配信できるのは承認済みの版で、そのテナントが使える教材（標準・同じパートナーの監修・自社）だけ（トリガー）
- `learning_events` と `audit_events` は UPDATE / DELETE 禁止、`evidence_reports` は DELETE 禁止（トリガー＋ `app_user` の権限）
- `course_versions` / `slides` / `quizzes` の `partner_id` / `tenant_id` は親の教材から自動で入る
- public の全表で RLS を有効化・FORCE 済み。ポリシーは `db/migrations/0001_rls_policies.sql`（T02）

## RLS（誰に何が見えるか）

`set_config` で渡された値はそのまま信じず、`memberships`（管理者の所属）・`members`（受講者）と照合した「有効な文脈」で絞る。

| 文脈 | 判定する関数 | 見える行 | 書ける行 |
| --- | --- | --- | --- |
| テナント管理者 | `app.active_tenant_id()`（user_id × tenant_id の有効な所属） | 自社の全業務データ・自社版と監修・標準の教材 | 自社の行（`tenant_owner` / `tenant_admin`。`tenant_viewer` は読むだけ） |
| OEM（パートナー担当） | `app.active_partner_id()`（user_id × partner_id の有効な所属） | 担当テナントの企業・配信・教材、共有を許可された社内規定。**受講者個人の行は見えない** | 企業の登録・更新、担当パートナーの教材 |
| 受講者 | `app.active_member_id()`（member_id × tenant_id、無効化されていない人） | 自分の行・自分の受講記録・対象の配信・教材 | 自分の受講記録の更新、自分の学習ログの追記 |
| どれでもない | — | 0行 | なし |

- OEM が受講状況を見るときは集計関数 `app.partner_delivery_summary()`（配信ごとの対象・完了人数・平均点）を使う
- 受講者の文脈（member_id）は、サーバーが Cookie を `app.resolve_learner_session()` で確かめてから設定する（T06）

## 受講者のログイン（T06）

| 関数 | 呼ぶ人 | 内容 |
| --- | --- | --- |
| `app.issue_learner_link(受講者, 配信, 鍵のハッシュ)` | 会社の管理者（owner / admin） | 自社の有効な受講者にだけ発行。配信を指定するなら本人がその配信の対象であること。期限は受講期限の日の終わり（日本時間）、過ぎた配信・配信なしは14日 |
| `app.issue_learner_links_by_email(メール, ハッシュの配列)` | ログイン前の受講者 | メールが一致する有効な受講者ごとに14日のリンクを発行。2分以内の再依頼は発行しない |
| `app.peek_learner_link(ハッシュ)` | リンクを開いたとき（GET） | 状態（有効・使用済み・期限切れ・使えない）を返す。**使用済みにはしない**（メールのセキュリティ機能が先に開いても使える） |
| `app.redeem_learner_link(ハッシュ, Cookie のハッシュ)` | 「受講を始める」（POST） | リンクを使用済みにし、30日のログイン状態を作る |
| `app.resolve_learner_session(Cookie のハッシュ)` | 受講画面を開くたび | 有効なら本人を返し、期限を30日後に延ばす（書き込みは1時間に1回まで） |
| `app.revoke_learner_session(Cookie のハッシュ)` | ログアウト | ログイン状態を取り消す |

2つの表は RLS を有効にしてポリシーを置かず、`app_user` の権限も外している（直接は読み書きできない）。
- テスト：`npm run db:test:rls`（PGlite。A社・B社・閲覧のみ・OEM・受講者・なりすましの各文脈で確認）

## 配信とメール通知（T07）

| 関数 | 呼ぶ人 | 内容 |
| --- | --- | --- |
| `app.mail_sent_today()` | アプリ | 今日（日本時間）送ったメールの数（全社合計。Resend の上限は全社共通のため） |
| `app.lock_mail_quota()` | 配信・リマインドの前 | 同時に送って上限を超えないよう、送信を1つずつ順番にする |
| `app.prepare_auto_reminders(上限, ハッシュの配列)` | 自動リマインド（ログイン前） | 期限の3日前〜当日・配信から1日以上・未修了・メールあり・まだ自動リマインドを送っていない人を選び、新しいリンクを発行。上限を超える分は「上限で未送信」と記録 |
| `app.record_auto_reminder_results(結果)` | 自動リマインド（送信後） | 送信の結果を `mail_logs` に記録（15分以内にこの仕組みが発行したリンクの分だけ） |
| `app.issue_learner_links_by_email(メール, ハッシュの配列, 上限)` | ログイン前の受講者 | T06 の関数に上限の確認と送信記録を追加 |

`mail_logs` は追記のみ（変更・削除はトリガーで拒否）。見られるのは自社の管理者だけ。
- 1日の上限：環境変数 `MAIL_DAILY_LIMIT`（既定100）。配信・手動リマインドは超えるなら何も作らず送らない
- 自動リマインドの呼び出し：`/api/cron/reminders`（`Authorization: Bearer CRON_SECRET`）。開発中は `npm run ops:remind`

## 受講記録・学習ログ（T08）

| 関数 | 呼ぶ人 | 内容 |
| --- | --- | --- |
| `app.learner_record_slide(配信, スライド番号, 滞在秒数)` | 受講者本人 | 本人の受講中の配信だけ。番号が範囲外なら拒否。初回は受講開始（`course_start`）。滞在秒数は 0〜1800 秒に丸める |
| `app.learner_submit_quiz(配信, 回答の配列)` | 受講者本人 | 全スライドを見ていなければ拒否。DB の正解で採点し、1問ずつ `quiz_answer`（正誤つき）と `quiz_submit` を記録。全問正解で修了（`course_complete`）。修了後の受け直しは記録だけ |

受講者は `enrollments` の更新・`learning_events` の追記を直接はできない（ポリシーを外した）。書き込みはこの2つの関数からだけ。

## 教材生成の履歴と月の上限（T09）

表 `ai_generations`：1回の生成につき1行（会社・実行した人・テーマ・モデル・入出力のトークン数・結果・所要時間・作った教材の版）。

| 関数 | 呼ぶ人 | 内容 |
| --- | --- | --- |
| `app.start_ai_generation(テーマ, モデル, 月の上限, 連続の上限, 分)` | 会社の管理者（閲覧のみは不可）・OEM | 今月（日本時間）の回数・同じ人の短時間の回数・同時実行を確かめ、実行中の行を作る |
| `app.finish_ai_generation(ID, 結果, …)` | 始めた本人 | 実行中の行に結果を1回だけ書き込む |
| `app.ai_generations_this_month(パートナー, 会社)` | アプリ | 今月の回数（失敗は数えない） |

直接の追記・変更・削除はできない（権限とトリガー）。見えるのは自社の行（OEM は会社を指定しない OEM 自身の生成）だけ。

## 確認テストの合格基準とカテゴリ（T11）

- 合格基準：`tenants.pass_rate`（正答率 %、既定80）。会社の管理者が変えられる。これから受けるテストに使われ、修了済みの記録は変わらない
- 採点：`app.learner_submit_quiz(配信, 回答[])`。回答は元の問題の順番に並べた、元の選択肢の番号（画面で並べ替えても選択肢そのもので採点）。
  不合格のときは問題ごとの○×と選んだ選択肢の解説だけを返し、正解・全体の解説・選択肢ごとの解説は合格（または修了済み）のときだけ返す
- カテゴリ：`quizzes.category` は次の10種か空（`quizzes_category_check`）。password / phishing / removable_media / personal_info / telework / sns / incident_report / physical / malware / cloud。表示名は `lib/deck-rules.ts`
- 会社の管理者は、自社の契約に関わる列（`partner_id`・`slug`・`plan_code`・`status`・契約日）を変えられない（トリガー `tenants_guard`）。変えられるのは OEM と運営だけ

## 社内規定の解析（T13）

- 流れ：PDF を登録（`policies.status = extracting`）→ Claude API がルールを抽出（`review`、ルールは `pending`）→ 会社の管理者が確認・修正して有効化（規定は `active`、使うルールは `active`、使わないルールは `disabled`）。失敗は `failed`、削除は `archived`
- 教材生成に使うのは「`active` の規定の `active` のルール」だけ。確認前のルールは使わない
- 原本は保存しない（`storage_path` は空）。`extracted_text` に AI が書き起こした本文、`file_sha256` に原本のハッシュ値を残す（同じファイルの二重登録を防ぐ）
- ルール：`category`（確認テストの10カテゴリの表示名か「その他」）、`value`（規定値）、`article_ref`（条番号）、`source_excerpt`（抽出元の条文）
- 解析中のまま10分たった規定は、画面では「解析に失敗」と表示する
- 登録・確認・有効化は会社の管理者（編集権限あり）だけ（RLS）。OEM は共有を許可された規定を見るだけ

## 教材の承認・版・標準教材（T14、マイグレーション 0007〜0009）

- 状態：生成 → 編集（`course_versions.status = draft`）→ 承認（`approved`、`courses.current_version_id`）→ 配信。配信できるのは承認済みの版だけ（既存のトリガー）
- 改訂は次の版（`version_no + 1`）の下書きを作り、承認すると前の版は `retired` になる。配信・受講記録は前の版に紐づいたまま残る
- 承認済み・廃止の版の中身（`slides`・`quizzes`）は変えられない。下書き以外の版は消せない。承認後に変えられるのは `approved → retired` だけ（トリガー `slides_content_guard`・`quizzes_content_guard`・`course_versions_guard`。アプリの接続に効き、運営のスクリプトは対象外）
- 承認時に中身のハッシュ値（`content_sha256`。スライドとクイズの JSON の SHA-256、`lib/deck-hash.ts`）を残す
- `course_versions.supervision`：`unsupervised`（監修前）/ `supervised`（監修済み）。会社の管理者は変えられない（運営だけ）
- 標準教材の3段階：下書き＝AI下書き（配信不可・一覧に出ない）、承認済み＋監修前＝確認済み（監修前）、承認済み＋監修済み＝監修済み。手順は `docs/standard-courses.md`
- 標準教材＋自社規定の差し込み：自社版（`scope = tenant`）を作り、`source_course_id`・`source_version_id` に元の教材と版を残す
- `slides.section`：構成の中での役割（導入・事例・リスク・一般ルール・自社のルール・まとめ）
- `ai_generations.kind`：`deck`（教材の生成・差し込み）/ `standard_deck`（運営による標準教材の作成。会社なしの行だけ。0009）/ `policy_extract`（規定の抽出）/ `policy_transcribe`（本文の書き起こし）。月の生成回数に数えるのは `deck` だけ。種類は変えられない（例外：運営が会社なしの `deck` を `standard_deck` に付け替えるときだけ）。`policy_id` で規定とつなぐ。規定の費用は `app.record_ai_usage()` で記録する
- 保存した版は `app.link_ai_generation()` で生成履歴に書き込む（一度だけ）

## 証跡 PDF（T15、マイグレーション 0010）

- `evidence_reports`：発行のたびに1行。発行時点の受講記録・教材の版と改訂履歴・配信と通知の履歴を `snapshot`（JSON）に凍結し、`snapshot_sha256` を残す
- 発行した PDF はそのまま Cloudflare R2（非公開バケット、D9）の `evidence/<tenant_id>/<証跡の id>.pdf` に保存し、上書きしない（同じ名前があれば保存を断る）。再ダウンロードは、権限を DB で確かめてから期限5分の署名URLで渡す。プログラム・ライブラリ・フォントが変わっても、発行時の PDF とハッシュ値はそのまま一致する。保存方式にする前に発行した証跡は、最初の再ダウンロードのときにスナップショットから作り直し、ハッシュ値が一致したときだけ保存する
- `pdf_sha256`：発行時に作った PDF の SHA-256。最初の1回だけ書ける（null → 値）。それ以外の更新と削除はできない（トリガー `evidence_reports_guard`。運営のスクリプトにも効く）。確認用の発行は確認用の会社（test-check）でだけ行う
- 文書番号：`EV-<会社のslug>-YYYYMMDD-NNN`（日本時間の発行日ごとの連番）
- 検証：`verify_token`（64桁の英数字）を発行時にアプリで作り、検証 URL（`/verify/<token>`）をスナップショットと PDF の QR コードに入れる。`app.verify_evidence(token)`（security definer、app_user だけ実行可）は文書名・文書番号・会社名・発行日時・ハッシュ値・期間・対象と修了の人数だけを返す（受講者の氏名は返さない）。検証ページはログイン不要・検索エンジンに載せない。照合はブラウザの中で計算し、ファイルは送らない
- 絞り込み：期間（配信日、日本時間）・教材・グループ（今の所属）。取り消した配信は含めない。学習時間はスライドの閲覧時間（`learning_events` の `slide_view`）の合計。1回の発行は受講者 2,000 行まで

## 弱点分析の集計（T16、マイグレーション 0011）

| 関数 | 呼ぶ人 | 内容 |
| --- | --- | --- |
| `app.partner_category_summary()` | OEM | 自分のパートナーの会社ごと・カテゴリごとの回答数・不正解数・回答した受講者数。各受講の初回の回答だけを数える。回答した受講者が5人未満の分野は返さない（個人の正誤を推測できないように） |

会社の管理者は、自社の `learning_events`（RLS で自社の行だけ）から同じ集計をする（`lib/dal/insights.ts`）。カテゴリは回答の記録（`payload.category`、T11 以降）にあればそれを、なければ問題の番号から `quizzes.category` を引く。

## 動画教材（V07・V08、マイグレーション 0014）

| 表・列 | 内容 |
| --- | --- |
| `course_videos` | 書き出した動画。版（下書き不可）ごと・会社ごとに1本（`tenant_id` が空なら全社共通）。R2 の保存場所・sha256・長さ・チャプター・クレジット・書き出し時間。アプリからは読むだけ（RLS は教材と同じ見え方） |
| `deliveries.learning_mode` | 受講形式（`slides` / `video`）。動画のない版は `video` にできない |
| `enrollments.video_*` | 見た動画・見た範囲・最後に受け付けた時刻・見終えた時刻。書き込みは `app.learner_record_video` だけ |

- `app.video_for(版, 会社)`：会社の動画を優先して1本選ぶ
- `app.learner_submit_quiz`：受講形式が動画で動画があれば、見終えていないと断る（動画が消えたらスライドの確認に戻る）
- 手順と画面の確かめ方は `docs/video-lessons.md`

## 監査ログ（T23、表は 0000 で作成済み）

`audit_events` に、だれが・いつ・どの会社で・何をしたかを残す（`lib/dal/audit.ts`）。追記専用（更新・削除はトリガーと権限で禁止。所有者ロールでも書き換えられない）。

| action | いつ | metadata（個人情報は入れない） |
| --- | --- | --- |
| `auth.login` | 管理者のログイン（Better Auth のセッション作成時） | 所属のロール |
| `delivery.create` / `delivery.remind` | 配信・手動リマインド（配信と同じトランザクション） | 教材名・期限・対象人数・送信数 |
| `course_version.approve` | 教材の版の承認 | 教材の slug・題名・版番号 |
| `evidence.issue` / `evidence.download` | 証跡 PDF の発行・再ダウンロード | 文書番号・期間・人数・ハッシュ値 |
| `policy.upload` / `policy.activate` / `policy.deactivate` / `policy.archive` | 社内規定の登録・有効化・取り消し・削除 | ファイル名・ハッシュ値・ルール数 |
| `members.import` | 受講者の CSV 一括登録 | 件数 |

- 会社の操作は `tenant_id`（とその `partner_id`）に、OEM の操作は `partner_id` だけに結びつける。RLS により、書けるのは自分の操作だけ、読めるのは自社の管理者（編集権限あり）と、OEM の自分の操作だけ
- `ip` は Vercel が付け直す `x-real-ip`、`user_agent` は 300 文字まで。記録に失敗しても操作は止めない（エラーの種類だけをログに出す）
- 自動リマインド（定期実行）と運営スクリプトの操作は記録しない（送信は `mail_logs`、運営の操作はスクリプトの出力に残る）

## シードの中身（`npm run db:seed:generate`）

| 会社 | 受講者 | グループ | 配信（完了 / 対象） |
| --- | --- | --- | --- |
| 株式会社スマートフロー | 30名（＋無効1名） | 管理職8・新入社員4 | 標的型メール 9/30、パスワード（管理職）8/8、個人情報 26/30 |
| 千代田コンサルティング | 22名 | 管理職4・新入社員3 | 個人情報 5/22、パスワード 19/22 |
| A株式会社 | 48名 | 管理職6・新入社員12 | 個人情報 41/48、パスワード（新入社員）7/12、標的型メール 41/48 |

- constants にある配信は、対象人数と完了人数を constants の値（これまでのデモ画面の数字）に合わせた
- constants の受講記録（名前付き12件）はそのまま入れ、配信がない組み合わせは「全社員向け・完了率85%」の配信を補った
- 完了者には学習ログ（スライドごとの滞在秒数・クイズの回答・合否）を入れた

## シードに入れなかったデモデータ

| データ | 扱い |
| --- | --- |
| サンプル規定「D社」「E社」（`POLICY_PROFILES.d / e`） | テナントではないため。教材生成画面のデモ用に constants に残す |
| 証跡の固定データ（`EVIDENCE_REPORTS`）・弱点の集計（`COMPANY_WEAKNESS`） | T15・T16 で実データから作るため |
| 提案パイプライン・審査スケジュール | P2 のため constants のまま |
