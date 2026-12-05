# DB（Neon / PostgreSQL）

| 項目 | 内容 |
| --- | --- |
| DB | Neon（PostgreSQL 18。開発用 `isms-edu-dev`、シンガポール） |
| ORM | Drizzle（問い合わせ用の定義：`lib/db/schema.ts`） |
| 認証 | Better Auth（`auth` スキーマ：users / sessions / accounts / verifications） |
| マイグレーション | `db/migrations/*.sql`（手書き SQL。これが DB 構造の正） |
| シード | `db/seed.sql`（`constants/*.ts` から自動生成。デモ用パートナー `demo`） |
| 表の説明・ER図 | `db/SCHEMA.md` |

## 接続とロール

| 環境変数 | 置き場所 | ロール | 使う場所 |
| --- | --- | --- | --- |
| `DATABASE_URL_UNPOOLED` | Vercel の Neon 連携（`.env.development.local` に取り込む） | `neondb_owner`（表の所有者） | マイグレーション・シード・ロール設定のスクリプトだけ（直接接続） |
| `DATABASE_URL` | 同上 | `neondb_owner` | **ホスト名だけ**をアプリが使う（プール接続） |
| `APP_DB_PASSWORD` | `.env.local` と Vercel の Preview / Development（Production には入れない） | `app_user` のパスワード | アプリの接続・`npm run db:setup-app-role` |

- アプリは `DATABASE_URL` の接続先に、ユーザーを `app_user`・パスワードを `APP_DB_PASSWORD` に差し替えて接続する（`lib/db/url.ts`、方式A）。`neondb_owner` は BYPASSRLS を持つため、そのままではアプリに使わない。
- アプリは `withDbContext({ userId, partnerId, tenantId, memberId }, tx => ...)` の中でだけ DB を使う。トランザクションの先頭で `set_config('app.tenant_id', ..., true)` などを実行し、RLS ポリシーが `app.current_tenant_id()` などで行を絞り込む。値はトランザクションが終わると消える（Neon のプール接続＝トランザクション単位でも安全）。
- `lib/db/index.ts` は、接続ロールが表の所有者・SUPERUSER・BYPASSRLS のどれかなら最初の利用時に止まる。
- `auth` スキーマは、Better Auth がログイン前に読むため RLS の対象外にしている。

## 初回セットアップ（Neon）

```bash
npx vercel link                                                        # このフォルダを Vercel の isms-edu-proto に紐づけ
npx vercel env pull .env.development.local --environment=development    # 接続情報を取り込む
# .env.local に APP_DB_PASSWORD（24文字以上）を書いてから
npm run db:migrate            # 表・関数・app_user ロールを作る
npm run db:setup-app-role     # app_user にログインとパスワードを付ける
npm run db:seed               # デモ用データ（demo パートナー）を入れる（デモ・検証環境のみ）
npm run db:verify             # 件数と、app_user で見える行（RLS の効き目）を確かめる
```

## 変更の手順

1. `db/migrations/NNNN_名前.sql` を追加し、`db/migrations/meta/_journal.json` に1件追加する（`when` は前の値より大きくする）
   - 文の区切りには `--> statement-breakpoint` を入れる（PGlite と Neon で1文ずつ実行するため）
2. `lib/db/schema.ts` の列を合わせる
3. `npm run db:check`（PGlite で適用・シード投入・Drizzle との一致・拒否すべき操作を検証）と `npm run db:test:rls`（RLS とデータ分離のテスト）
4. 本番・検証の Neon への適用（`npm run db:migrate`）は、確認を取ってから行う

### Claude API の使用量のテスト

`npm run test:ai-usage`：Claude API を呼ばず、模擬の応答で、呼び出しごとの記録（`ai_api_calls`）と企業ごとの集計・料金の見込み・RLS・期間・CSV を確かめる（組み込みの Postgres で動く。本物の API キーは読まない）。詳しくは `docs/api-usage.md`。

### データ0件で画面が落ちないことのテスト

`npm run test:empty`：開発用 DB を使うアプリを起動しておき（`npm run build` のあと、開発用 DB の値で `next start`。既定は http://localhost:3000、別のポートなら `TEST_BASE_URL`）、「契約企業0社のパートナーの管理者」と「データ0件の会社の管理者」でログインして、管理画面の全ページが開くこと、画面の上部に DB のパートナー名が出ること、デモの見本の文言（`constants/` の会社名・パートナー名・担当者名・提案の題名、「デモ用データ」の印）がログイン画面・受講者のログイン画面・管理画面に出ないことを確かめる。確認専用のパートナー `test-empty-oem`・`test-empty-co`（会社 `test-empty`）とアカウント（`@example.test`）を開発用 DB に作って使い回す（デモの会社には入れない）。本番の DB では動かない。

- 本番と同じくデモなしで確かめるため、`NEXT_PUBLIC_DEMO_MODE=false npm run build` でビルドし、起動にも同じ値を渡す（`.env.local` はデモ環境の設定のため。デモのアプリに向けるとテストは止まる）
- `next start`（production モード）は `.env.development.local` を読まず、`.env.production.local` を読む。開発用 DB で動かすときは `DATABASE_URL`・`APP_DB_PASSWORD` などを開発用の値で明示して起動する

`drizzle-kit generate`（スキーマからの自動生成）は使わない。RLS・トリガー・複合外部キーを手書き SQL で管理しているため。`npx drizzle-kit studio` で中身を見るのは可。

## シードの作り直し

```bash
npm run db:seed:generate   # constants/*.ts と scripts/db/generate-seed.ts から db/seed.sql を作る
npm run db:check
```

受講者の人数・配信ごとの完了人数は `scripts/db/generate-seed.ts` の `TENANT_PLAN` と `constants/distribution.ts` で決まる。

## 開発用 DB の作り直し

`npm run db:rebuild-dev`（確認だけ）→ `-- --rehearse`（作り直してから取り消す）→ `-- --execute --confirm <接続先の名前>`。表をすべて消してマイグレーションとシードを入れ直す（1つのトランザクション）。本番のパートナーがある DB では止まる。手順と、作り直した後の作業は `docs/dev-db-rebuild.md`。

## 運営用スクリプト（T03）

運営（プラットフォーム管理者）向けの画面と RLS ポリシーはまだないため、モニター期間は所有者ロールで動くスクリプトで運用する。

| コマンド | 内容 |
| --- | --- |
| `npm run ops:partner:create -- --slug <slug> --name "<会社名>" --brand "<サービスの表示名>"` | 本番のパートナー（OEM 事業者、`is_demo = false`）を登録。slug `demo` は使えない |
| `npm run ops:tenant:create -- --partner <slug> --slug acme --name "株式会社アクメ" [--trial]` | 契約企業を登録。`--partner` は必須（モニター企業は本番のパートナー、営業デモ・確認用はデモ用パートナー `demo`）。モニター企業は `--trial`（AI 生成の月の上限が100回） |
| `npm run ops:tenant:purge -- --tenant <slug> [--rehearse \| --execute --confirm <slug>]` | モニター終了時に会社のデータをすべて削除（`docs/operations.md` の「モニター終了時のデータ削除」）。引数なしは件数の確認だけ、`--rehearse` は消してから取り消す。本契約（active）の会社は断る |
| `npm run ops:invite -- [--partner <slug>] --tenant acme --email <アドレス> --name "<氏名>"` | 管理者を招待（所属を登録し、72時間有効の初回パスワード設定リンクをメールで送る。`--no-send` で送らない）。同じ slug の会社が複数のパートナーにあるときは `--partner` が必要 |
| `npm run ops:demo-accounts` | デモ用アカウント3件を作成・パスワードを合わせ直す（`DEMO_ACCOUNT_PASSWORD`） |
| `npm run mail:test -- <アドレス>` | 送信テスト |
| `npm run video:upload -- --lesson <動画ID> --course <slug> [--tenant <slug>] [--execute]` | 書き出した動画を R2 に置き、教材の版に紐づける（開発用 DB だけ。`docs/video-lessons.md`） |
| `npm run db:prod:setup [-- --check \| --apply --confirm <接続先の名前>]` | 本番 DB の初期設定（マイグレーション・app_user）と確認。`.env.production.local` だけを読む（`docs/operations.md` の「本番 DB の初期設定」） |
| `npm run db:backup -- --out <ファイル> \| --upload` | DB のバックアップを手で作る（本番は毎日自動。`docs/backup.md`） |
| `npm run db:restore -- --file <ファイル> --pglite \| --target <ファイル> --rehearse` | バックアップを空の DB に復元する（`docs/backup.md` の「復元のしかた」） |

### テスト用データとモニター企業のデータの分け方（T22）

- **デモ用パートナー `demo`**（`is_demo = true`）：営業デモの3社（`db/seed.sql`）と確認用の会社（`test-check`）。開発用・Preview の DB にだけ置く
- **本番のパートナー**（`ops:partner:create` で作る）：モニター企業。本番 DB にはデモ用パートナーを入れない（`npm run db:seed` を本番 DB に実行しない）
- パートナーが違えば、OEM の画面・集計・RLS はすべて別になる（OEM 担当者は自分のパートナーの会社しか見えない）
- 架空のアドレス用のドメイン（`.example`・`.test`・`.invalid`・`.localhost`・`example.com/net/org`）には、メール送信の処理がどの経路でも送らない（`lib/email/send.ts`。一括送信では「失敗」として送信履歴に理由が残る）

認証とメールの環境変数：`BETTER_AUTH_SECRET`、`BETTER_AUTH_URL`、`RESEND_API_KEY`、`MAIL_FROM_ADDRESS`、`MAIL_FROM_NAME`、`NEXT_PUBLIC_DEMO_MODE`（`true` のときだけデモ用ボタンを表示。ビルド時に決まる）、`DEMO_ACCOUNT_PASSWORD`、招待リンクの URL は `APP_BASE_URL`（なければ `BETTER_AUTH_URL`）。

ファイル保存（Cloudflare R2、D9）の環境変数：`R2_BUCKET`、`R2_ENDPOINT`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`（開発用はバケット `isms-edu-dev` 専用のトークン。Vercel には Preview・Development だけに登録し、本番用は T24 で別に作る）。バケットは公開せず、ファイルは期限付きの署名URLで渡す（`lib/storage/r2.ts`）。
