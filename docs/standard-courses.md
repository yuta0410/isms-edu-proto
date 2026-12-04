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

## 3. 直すところがあれば、JSON を直して取り込む

`standard-review/security-policy.json` をテキストエディタで直し（`title`・`bullets`・`narration`・`question`・`options`・`answer_index`（正解の番号。0 から数える）・`explanation` など）、取り込む：

```
npm run ops:standard -- import security-policy standard-review/security-policy.json --by <運営のメール>
```

AI下書きの中身が置き換わる。取り込んだら、もう一度 export して確かめる。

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
