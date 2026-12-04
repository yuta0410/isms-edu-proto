# 研修動画（video/）

情報セキュリティ教材を、ナレーション・字幕・チャプター付きの研修動画（16:9）にする Remotion プロジェクトです。
本線の Next.js アプリとは独立しています（`package.json` と `node_modules` はこのフォルダの中）。

- 入力：本線の `constants/courses.ts`（教材）と `constants/local-rules.ts`（社内規定）を**読むだけ**
- 見た目：パワーポイントのような2D（React・SVG・CSS）。Three.js は使わない
- 流用元：`C:\Users\stein\Desktop\仕事\YouTube動画生成`（読むだけ。コピーして研修向けに書き換えた）

## 準備

```
cd video
npm install
```

ナレーションを作るときは、VOICEVOX（アプリ）を起動しておきます（VOICEVOX Engine がポート 50021 で動きます）。

## 使い方

| やること | コマンド |
| --- | --- |
| 動画台本を作る（音声なしの仮の長さで、見た目を確認できる） | `node pipeline/script.ts password-mfa --policy=d` |
| 見た目を確認する（Remotion Studio。ポート 3001） | `npm run studio` |

- 教材ID：`personal-info`／`password-mfa`／`phishing`
- `--policy=<規定ID>`：社内規定を反映する（`d`／`e`／`smart-flow`／`chiyoda`）。省略すると一般の教材
- 出力：`public/lessons/<教材ID>--<規定ID>/script.json`（動画台本）・`timeline.json`（場面の時刻・字幕・チャプター）

## フォルダ

| 場所 | 中身 |
| --- | --- |
| `src/types.ts` | 動画台本・タイムラインの型 |
| `src/script/` | 教材 → 動画台本の変換（`buildScript.ts`）、タイムラインと字幕（`timeline.ts`） |
| `src/slides/Slides.tsx` | スライド部品（表紙・目次・箇条書き・流れ・比較・まとめ・案内・クレジット） |
| `src/captions/Captions.tsx` | 字幕 |
| `src/compositions/Lesson.tsx` | 研修動画のコンポジション |
| `src/theme.ts` | 配色・フォント・画面の割り付け（ブランド色は本線の T17 で決まったら差し替える） |
| `pipeline/` | 台本づくり・ナレーション・書き出しのコマンド |
| `formats/training.json` | 16:9 の設定（大きさ・fps・間の長さ・分割書き出しのコマ数） |
| `data/layout-overrides.json` | スライドごとの見せ方の上書き（任意） |
| `licenses/` | 使っているライブラリ・フォント・音声のライセンスの記録 |
| `docs/types-proposal.md` | 本線の `lib/types.ts` への追加の提案 |
