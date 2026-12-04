# 標準教材の確認と承認の手順（運営用・T14）

標準教材は、全社で共通に使う教材（IPA などの公開資料を根拠にしたもの）。運営が登録し、状態は3段階。

| 状態 | 意味 | 配信 | 画面の表示 |
| --- | --- | --- | --- |
| AI下書き | AI が作ったまま。運営の確認前 | できない（各社の一覧にも出ない） | — |
| 確認済み（監修前） | 運営が内容を確認して承認した版 | できる | 「監修前」 |
| 監修済み | 監修者（青木様）の監修を反映して承認した版 | できる | 「監修済み」 |

操作はすべて `npm run ops:standard -- <コマンド>`（`scripts/ops/standard-courses.ts`）。DB の所有者ロールで直接操作するので、対象の DB（開発用か本番か）を `.env.development.local` で確かめてから実行する。

## 1. 一覧を見る

```
npm run ops:standard -- list
```

各教材の状態（第何版が確認済みか、AI下書きがあるか）とスライド数が出る。

## 2. AI下書きを確認する

```
npm run ops:standard -- export security-policy
```

`standard-review/security-policy.html`（確認用）と `standard-review/security-policy.json`（修正用）ができる（このフォルダは Git に入れない）。HTML をブラウザで開き、次を確認する：

- 内容が正しいか（法律・制度の説明、数値、用語）。最新の公開資料と食い違っていないか
- 出典の資料が、そのスライドの根拠として適切か
- 確認テストの正解が1つに決まるか。解説が正解の理由になっているか
- 特定の会社だけのルールが混ざっていないか

標準教材のルール（取り込み・生成のときに機械的に確かめる）：

- 全社共通なので「自社のルール」の部（`company_rule`）は入れない。誰にでも当てはまる「実践のポイント」は一般ルールの部に入れる（標準教材だけ一般ルールの部を最大6枚にできる）
- 「当社」「自社」「弊社」「管理者からの指示」「一般ルールより優先」「ある会社では」などは、教材名・説明・スライド・ナレーション・問題・解説のどこにも使わない（`lib/deck-rules.ts` の `STANDARD_FORBIDDEN_PHRASES`）
- 事例は架空なので「よくある手口（失敗）をもとにした例」と分かるように書く。事例のスライドの出典は「出典（手口の説明）」と表示し、手口の説明の根拠として扱う
- 所要時間は書かずに計算する：ナレーションの文字数 ÷ 300（1分300字）＋ 問題数 × 0.5分 を四捨五入（`estimateMinutes`）
- 内容の統一：偽サイトにパスワードを入力したら「すぐ報告し、指示に従ってパスワードを変更する」。ウイルス感染が疑われたら「ネットワークから切り離し、電源は切らずに報告し、指示に従う」
- 問題の場面は教材ごとに変え、ほかの教材と同じ形の問題を作らない

## 3. 直すところがあれば、JSON を直して取り込む

`standard-review/security-policy.json` をテキストエディタで直し（`title`・`bullets`・`narration`・`question`・`options`・`answer_index`（正解の番号。0 から数える）・`explanation` など）、取り込む：

```
npm run ops:standard -- import security-policy standard-review/security-policy.json --by <運営のメール>
```

AI下書きの中身が置き換わる。取り込む前に、文字量・構成・カテゴリ・上の標準教材のルールを確かめ、合わなければ取り込まずに理由を一覧で出す。所要時間は計算値に置き換わる。取り込んだら、もう一度 export して確かめる。

## 4. 承認する（確認済み・監修前）

```
npm run ops:standard -- approve security-policy --by <運営のメール>
```

各社の管理者の教材ライブラリに「監修前」として表示され、配信・自社規定の差し込みができるようになる。前に承認した版があれば「廃止」になり、各社が配信済みの教材と受講記録は前の版のまま残る。

## 5. 監修後

- 監修で修正があった：export → JSON を修正 → import（新しい版の下書きになる）→ `approve <slug> --supervised --by <メール>`（監修済みとして承認）
- 修正がなかった：`supervise <slug> --by <メール>`（承認済みの版を、内容を変えずに「監修済み」にする）

## AI下書きを作り直す・テーマを足す

- `generate --by <メール>`：決まった8テーマのうち、AI下書きがないものを作る（1本 約1〜2分・約30〜40円）。`--only a,b` で絞れる
- テーマは `scripts/ops/standard-courses.ts` の `THEMES`
- 生成の費用は `ai_generations` に種類「標準教材の作成」（`standard_deck`）・運営のユーザー・会社なしの行で記録する（OEM や各社の月の生成回数には数えない）

## DB を作り直したとき・本番 DB（T24〜T26）

運営が確認して承認した版の中身は、`db/standard-courses/<slug>.json` に Git で保存してある（2026-12-05 に8本を確認。開発用 DB では運営ユーザーがいないため仮のアカウントで承認した）。DB を作り直したときや本番 DB を用意したときは、運営ユーザーを作ってから次を8本分行う：

```
npm run ops:standard -- import <slug> db/standard-courses/<slug>.json --by <運営のメール> --note "確認済みの版を取り込み"
npm run ops:standard -- approve <slug> --by <運営のメール>
npm run ops:standard -- list
```

slug：security-policy、personal-info、password-mfa、phishing、telework、incident-report、sns、outsourcing。監修で内容を変えたら、承認後に export で `db/standard-courses/` を書き出し直してコミットする（`npm run ops:standard -- export <slug> --out db/standard-courses`、HTML は消す）。
