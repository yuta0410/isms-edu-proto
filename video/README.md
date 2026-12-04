# 研修動画（video/）

情報セキュリティ教材を、ナレーション・字幕・チャプター付きの研修動画（16:9）にする Remotion プロジェクトです。
本線の Next.js アプリとは独立しています（`package.json` と `node_modules` はこのフォルダの中）。

- 入力：本線の `constants/courses.ts`（教材）と `constants/local-rules.ts`（社内規定）を**読むだけ**
- 見た目：パワーポイントのような2D（React・SVG・CSS）。Three.js は使わない
- 本線に組み込む部品（V06 プレビュー・V07 受講用の再生）：`src/player/`。組み込み手順は `docs/integration-guide.md`、再生方式の比較は `docs/playback-options.md`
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
| **まとめて作る（台本 → ナレーション → MP4）** | `npm run lesson -- password-mfa --policy=d` |
| 動画台本だけ作る（音声なしの仮の長さで、見た目を確認できる） | `npm run script -- password-mfa --policy=d` |
| ナレーションを作る（VOICEVOX が必要） | `npm run narrate -- password-mfa --policy=d` |
| MP4 に書き出す | `npm run render -- password-mfa --policy=d` |
| 確認用の静止画だけ作り直す | `npm run render -- password-mfa --policy=d --stills-only` |
| 語の読みを確かめる | `npm run reading -- ISMS 誤送信` |
| 見た目を確認する（Remotion Studio。ポート 3001） | `npm run studio` |
| 本線に組み込む部品の動作を確認する（ポート 3002） | `npm run player-demo` |
| 視聴の記録の計算のテスト | `npm test` |

- 教材ID：`personal-info`／`password-mfa`／`phishing`
- `--policy=<規定ID>`：社内規定を反映する（`d`／`e`／`smart-flow`／`chiyoda`）。省略すると一般の教材
- 途中の出力：`public/lessons/<動画ID>/script.json`（動画台本）・`narration.json`（区切りごとの音声の長さと読み）・`timeline.json`（場面の時刻・字幕・チャプター）・`audio/`（音声。git には入れない）
- 最終の出力：`out/<動画ID>.mp4`（チャプター入り）・`.chapters.json`（受講画面用のチャプター一覧）・`.render.json`（書き出し時間・音量）・`-start/-mid/-end.png`（確認用の静止画）
- 書き出しは同時実行数 1・ポート 3001。区間（600コマ＝20秒）ごとに分けて書き出し、止まっても続きから再開する。`--gl=angle` は3D部品を使う動画のときだけ付く（2Dだけの動画では付けない）
- 林さんのPCで書き出すときは `bash scripts/render-when-free.sh "password-mfa --policy=d" "phishing --policy=smart-flow"`：空きメモリが3GB以上になってから1本ずつ書き出し、止まったら1回だけ続きから再開し、メモリ使用量の最大値を `out/<動画ID>.render.json` の memory に記録する

## 声と読み

- 声の設定：`data/voice.json`（今は VOICEVOX の No.7「アナウンス」）。音声合成は `pipeline/tts/` の `TtsProvider` を実装すれば差し替えられる
- クレジット：`VOICEVOX:No.7` を動画の最後に表示する（`data/voice.json` の credit）
- 読み間違いの辞書：`data/reading-dict.json`（音声合成に渡す文だけを置き換える。字幕は変わらない）

## フォルダ

| 場所 | 中身 |
| --- | --- |
| `src/types.ts` | 動画台本・タイムラインの型 |
| `src/script/` | 教材 → 動画台本の変換（`buildScript.ts`）、タイムラインと字幕（`timeline.ts`） |
| `src/slides/Slides.tsx` | スライド部品（表紙・目次・箇条書き・流れ・比較・まとめ・案内・クレジット） |
| `src/visuals/Visuals.tsx` | 図解部品（不審メールの見本・パスワードの強さ・多要素認証の流れ・情報漏えいの経路・インシデント報告の流れ） |
| `src/captions/Captions.tsx` | 字幕 |
| `src/compositions/Lesson.tsx` | 研修動画のコンポジション |
| `src/player/` | 本線に組み込む部品：`LessonPreview`（V06）、`LessonMp4Player`・`LessonPlayer`（V07）、視聴の記録の計算（`watch.ts`） |
| `dev/` | 部品の動作確認ページ（`npm run player-demo`） |
| `src/theme.ts` | 配色・フォント・画面の割り付け（ブランド色は本線の T17 の値） |
| `pipeline/` | 台本づくり・ナレーション・書き出しのコマンド（`tts/` は音声合成の差し替え口） |
| `data/voice.json` | 声の設定 |
| `data/reading-dict.json` | 読み間違いを直す辞書 |
| `formats/training.json` | 16:9 の設定（大きさ・fps・間の長さ・分割書き出しのコマ数） |
| `data/layout-overrides.json` | スライドごとの見せ方と図解の指定（例：phishing の2枚目 → `phishing_mail`）。本線の `Slide` に `layout`・`visual` が入るまでの代わり |
| `licenses/` | 使っているライブラリ・フォント・音声のライセンスの記録 |
| `docs/types-proposal.md` | 本線の `lib/types.ts` への追加の提案 |
