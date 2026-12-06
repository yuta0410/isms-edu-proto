# 契約プラン（使える機能と月の上限）

企業ごとに契約プランを割り当て、プランで「使える機能」と「月の上限」を決める仕組み。2026-12-06 追加（マイグレーション `0015_plans.sql`）。

- **料金はここに持たない**（料金と、モニター以外のプランの中身は未定。決まってから足す）
- 今あるプランは **「モニター」（`monitor`）だけ**。すべての機能が使える
- 企業のプランは OEM の「顧客・アカウント管理」に表示する（**変更の画面はまだない**。料金が決まってから作る。それまでは運営が DB で変える）

## 機能（`plan_features.feature`）

今ある AI の機能と、プランで分けられる機能。

| 機能 | 中身 | 月の上限の数え方 | モニター |
| --- | --- | --- | --- |
| `deck_generate` | 教材の生成（AI） | 教材の生成の回数（`ai_generations` の `kind = 'deck'`。作り直しを含めて1回、失敗は数えない）。**自社規定の差し込みも同じ回数に入る** | 使える・月100回 |
| `deck_customize` | 標準教材への自社規定の差し込み（AI） | 上限は持たない（`deck_generate` の上限で数える） | 使える |
| `policy_extract` | 社内規定の読み取り（AI。ルールの抽出と本文の書き起こし） | 規定の登録の件数（その月に登録した数） | 使える・月10件 |
| `video_lesson` | 動画での受講（配信を「動画」にできる） | 上限なし | 使える |
| `video_generate` | 動画の生成（承認した版から動画を書き出す。AI は使わない。0017 で追加） | 上限なし（同時に1本まで） | 使える |
| `phishing_training` | 標的型メール訓練（0022 で追加。docs/phishing-training.md） | 上限なし（送信は1日のメールの上限の中）。AI の文面の生成は会社ごとに月 `PHISHING_AI_MONTHLY_LIMIT`（既定50回） | 使える |

- 「動画の生成」（`video_generate`）は 0017 で追加。会社の管理者が「動画にする」で書き出しを依頼するときに `app.request_render` が確かめる。運営のスクリプト（`npm run video:upload`）はプランに関係しない
- 標準教材の作成（`standard_deck`）は運営だけの操作なので、プランに関係しない
- OEM（パートナーの管理者）・運営の生成はプランではなく、環境変数 `AI_MONTHLY_LIMIT_PARTNER`（既定100回）で数える
- これまでの `AI_MONTHLY_LIMIT_TRIAL` / `_LIGHT` / `_STANDARD` / `_PREMIUM` と `POLICY_MONTHLY_LIMIT` は使わなくなった（設定が残っていても無視される）。連続実行の制限（`AI_BURST_LIMIT` など・`POLICY_BURST_LIMIT`）はこれまでどおり

## どこで確かめるか（サーバー側）

画面のボタンを隠すだけでなく、**DB の関数・トリガーで必ず確かめる**（アプリを経由しない呼び出しでも断る）。

| 操作 | 確かめる場所 | 断ったときの表示 |
| --- | --- | --- |
| 教材の生成・差し込み | `app.start_ai_generation(…, p_feature)`：機能が使えるか、プランの月の上限 | 「ご契約のプラン（モニター）では、この機能は使えません」「今月の生成回数の上限（100 回）に達しました」 |
| 社内規定の登録 | `policies` への追加のトリガー `app.policies_plan_check` | 「…社内規定の読み取りは使えません」「今月の規定の登録は上限（10件）に達しました」 |
| 動画での配信 | `deliveries` のトリガー `app.deliveries_mode_check` | 「…動画での受講は使えません」 |
| 動画の書き出し | `app.request_render` | 「…動画の生成は使えません」 |
| 標的型メール訓練 | `phishing_campaigns` のトリガー・`app.phishing_prepare_send`・`app.phishing_ai_check` | 「…標的型メール訓練は使えません」 |

- プランにない機能（`plan_features` に行がない機能）は使えない扱い
- 月の上限が空（`null`）なら上限なし
- 月は日本時間の1日から
- 画面の表示用に `app.my_plan_usage()`（自社のプラン・機能・今月の使用）。会社のホームの「今月の教材の生成：x / y 回」とプラン名はここから
- `plans`・`plan_features` はログインした管理者が読めるだけ（書けるのは DB の所有者＝運営）。会社の管理者は自社のプランを変えられない（`app.tenants_guard`）

## プランを足すときの手順

料金と中身が決まってから行う。**本番 DB を変える作業なので、実行前に確認を取る**。

1. **中身を決める**：プランのコード（英小文字・数字・`-`・`_`。例 `standard`）、表示名（例「スタンダード」）、4つの機能それぞれの「使える／使えない」と月の上限（`deck_generate` と `policy_extract` だけ上限を持てる。空なら上限なし）
2. **マイグレーションを書く**：`db/migrations/00xx_plan_<コード>.sql` を作り、`db/migrations/meta/_journal.json` に足す。例：

   ```sql
   insert into public.plans (code, name, description, sort_order)
   values ('standard', 'スタンダード', '（説明）', 2);
   --> statement-breakpoint
   insert into public.plan_features (plan_code, feature, enabled, monthly_limit) values
     ('standard', 'deck_generate', true, 30),
     ('standard', 'deck_customize', true, null),
     ('standard', 'policy_extract', true, 5),
     ('standard', 'video_lesson', false, null);
   ```

   4つの機能すべての行を入れる（行がない機能は「使えない」になるが、意図が分かるように明示する）
3. **確かめる**：`npm run db:test:rls`（プランの判定のテストがある）・`npm run db:check`。必要ならテストに新しいプランの確認を足す
4. **開発用 DB に適用**：`npm run db:migrate`。確認用の会社（デモ会社ではなく `test-*` の会社）に割り当てて、画面で使えない機能が断られることを確かめる
5. **本番 DB に適用**（確認を取ってから）：本番の手順（`docs/operations.md`）でマイグレーションを適用する
6. **企業に割り当てる**（運営。変更の画面ができるまで）：`update public.tenants set plan_code = 'standard' where slug = '<企業>';`。新しい企業は `npm run ops:tenant:create -- … --plan standard`
7. **案内を直す**：利用規約・料金表・操作マニュアルのプランの説明

### 機能を足すとき

1. `plan_features.feature` の決まり（check）に足すマイグレーションを書き、各プランに行を足す（既存のプランで使えるかを決める）
2. その操作の DB の関数・トリガーで `app.plan_feature(tenant_id, '<機能>')` を確かめる
3. `lib/plans.ts` の `PLAN_FEATURES`・`PLAN_FEATURE_LABELS`（・上限を持つなら `PLAN_LIMIT_UNIT`）と、`lib/db/schema.ts` の `planFeatures` に足す
4. テスト（`scripts/db/test-rls.ts` の「契約プラン」）に足す

### プランの中身を変えるとき

`update public.plan_features set monthly_limit = … where plan_code = … and feature = …;` をマイグレーションで行う（どの企業に効くかは、そのプランの企業すべて）。今月すでに上限を超えている企業は、その月は生成できなくなる（すでに作ったものは消えない）。

## 関係するファイル

- `db/migrations/0015_plans.sql`：表・判定の関数・トリガー・モニターのプラン
- `lib/plans.ts`：機能の名前と画面の表示
- `lib/dal/plans.ts`：自社のプランと今月の使用、OEM 向けの企業ごとのプラン
- `lib/dal/ai-generations.ts`・`lib/dal/policies.ts`・`lib/dal/delivery-writes.ts`：操作の前の案内（最終の確認は DB）
- `components/admin/tenants-view.tsx`：OEM の「顧客・アカウント管理」のプランの表示
