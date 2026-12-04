# DB（Neon / PostgreSQL）

| 項目 | 内容 |
| --- | --- |
| DB | Neon（PostgreSQL 17） |
| ORM | Drizzle（問い合わせ用の定義：`lib/db/schema.ts`） |
| 認証 | Better Auth（`auth` スキーマ：users / sessions / accounts / verifications） |
| マイグレーション | `db/migrations/*.sql`（手書き SQL。これが DB 構造の正） |
| シード | `db/seed.sql`（`constants/*.ts` から自動生成。デモ用パートナー `demo`） |
| 表の説明・ER図 | `db/SCHEMA.md` |

## 接続とロール

| 環境変数 | ロール | 使う場所 |
| --- | --- | --- |
| `DATABASE_URL_OWNER` | 表の所有者（Neon の `neondb_owner` など） | マイグレーション・シード・ロール設定のスクリプトだけ |
| `DATABASE_URL` | `app_user`（RLS を無視できない専用ロール） | アプリ（`lib/db/index.ts`） |
| `APP_DB_PASSWORD` | `app_user` のパスワード | `npm run db:setup-app-role` |

- アプリは `withDbContext({ userId, partnerId, tenantId, memberId }, tx => ...)` の中でだけ DB を使う。トランザクションの先頭で `set_config('app.tenant_id', ..., true)` などを実行し、RLS ポリシーが `app.current_tenant_id()` などで行を絞り込む。値はトランザクションが終わると消える。
- `lib/db/index.ts` は、接続ロールが表の所有者・SUPERUSER・BYPASSRLS のどれかなら最初の利用時に止まる。
- `auth` スキーマは、Better Auth がログイン前に読むため RLS の対象外にしている。

## 初回セットアップ（Neon）

```bash
# .env.local に DATABASE_URL_OWNER と APP_DB_PASSWORD を書いてから
npm run db:migrate            # 表・関数・app_user ロールを作る
npm run db:setup-app-role     # app_user にログインとパスワードを付ける
npm run db:seed               # デモ用データ（demo パートナー）を入れる（デモ・検証環境のみ）
# 表示された例をもとに DATABASE_URL（app_user）を .env.local に書く
```

## 変更の手順

1. `db/migrations/NNNN_名前.sql` を追加し、`db/migrations/meta/_journal.json` に1件追加する（`when` は前の値より大きくする）
   - 文の区切りには `--> statement-breakpoint` を入れる（PGlite と Neon で1文ずつ実行するため）
2. `lib/db/schema.ts` の列を合わせる
3. `npm run db:check`（PGlite で適用・シード投入・Drizzle との一致・拒否すべき操作を検証）
4. 本番・検証の Neon への適用（`npm run db:migrate`）は、確認を取ってから行う

`drizzle-kit generate`（スキーマからの自動生成）は使わない。RLS・トリガー・複合外部キーを手書き SQL で管理しているため。`npx drizzle-kit studio` で中身を見るのは可。

## シードの作り直し

```bash
npm run db:seed:generate   # constants/*.ts と scripts/db/generate-seed.ts から db/seed.sql を作る
npm run db:check
```

受講者の人数・配信ごとの完了人数は `scripts/db/generate-seed.ts` の `TENANT_PLAN` と `constants/distribution.ts` で決まる。
