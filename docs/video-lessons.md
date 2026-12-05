# 動画教材の置き方と画面の確かめ方（V06〜V08）

動画は `video/` で書き出した MP4 を Cloudflare R2（非公開）に置き、教材の版（`course_versions`）に紐づけます。受講者は署名付き URL（期限1時間）で再生し、どこまで見たかは DB の関数がサーバー側で確かめます。

## 1. 仕組み

| 項目 | 内容 |
| --- | --- |
| 動画の記録 | `course_videos`（マイグレーション 0014）。版ごと・会社ごとに1本（会社の欄が空なら全社共通）。会社の動画があればそちらを優先（`app.video_for`） |
| 受講形式 | 配信ごと（`deliveries.learning_mode`：`slides` / `video`）。動画のない版は `video` にできない。動画が消えたらスライドに戻る |
| 視聴の記録 | `enrollments.video_ranges`（見た範囲）・`video_completed_at`。書き込みは `app.learner_record_video` だけ。前回の記録からの経過秒数 ×1.1＋3秒より多く進んだ報告は受け付けない（早送りの改ざん対策）。チャプターの 95% を見たら視聴済み |
| 確認テスト | 受講形式が動画なら、全チャプターを見終えるまで `app.learner_submit_quiz` が断る |
| 視聴ログ | `learning_events` に `video_play` / `video_pause` / `video_progress`（範囲・視聴済みのチャプター・受け付けたか・動画のハッシュ） |
| クレジット | 受講画面と管理画面の動画の下に「ナレーション　VOICEVOX:No.7」（chapters.json の `voice_credit`） |
| 管理画面 | 教材ライブラリの「動画」：書き出した動画（受講者が見るもの）と、書き出し前のプレビュー（`@remotion/player`、音声なし）。教材をつくる画面の「動画で確認」も同じプレビュー。配信と進捗で受講形式を切り替え |

## 2. 動画を置く（`npm run video:upload`）

開発用の DB と R2 だけで動きます（本番の接続先・本番のパートナーがある DB では止まる）。

```
npm run video:upload -- --lesson phishing--smart-flow --course phishing --tenant test-check            # 確かめるだけ
npm run video:upload -- --lesson phishing--smart-flow --course phishing --tenant test-check --execute  # 置く
```

- 動画のチャプターの題名と版のスライドの題名が合わないと止まります。確認用に限り `--allow-mismatch` で入れられます
- 保存場所：`videos/<会社の ID か shared>/<版の ID>/<sha256>.mp4`（同じ名前は上書きしない）。差し替えても古いファイルは残し、会社の削除（`ops:tenant:purge`）と開発用 DB の作り直し（`db:rebuild-dev`）のときに消します
- 本番で使う手順は未整備です

## 3. 開発環境で画面を確かめる

1. ビルド：`NEXT_PUBLIC_DEMO_MODE=false npm run build`
2. 起動：`npm run start:dev-db -- --port 3005`（`next start` は本番の設定ファイルを読むため、このコマンドで開発用 DB の値を渡す。本番と同じ接続先なら起動しない）。`npm run dev` でもよい
3. 確認用の会社 test-check の管理者でログイン（パスワードは `npm run ops:invite` などで用意する）
   - 教材ライブラリ：「標的型メール攻撃への対策」「パスワード管理と多要素認証」に「動画あり」。「動画」ボタンで書き出した動画が再生でき、下にクレジットとチャプター。「プレビュー（書き出し前）」で版の内容の動画が動く
   - 配信と進捗：「受講形式：動画」。切り替えボタンでスライドに戻せる
   - 新しく配信するとき、動画のある教材なら「動画で受講する」のスイッチが出る
4. 受講者の画面：配信の受講者に受講リンクを発行して開く
   - 動画の下に「ナレーション　VOICEVOX:No.7」
   - シークバーを先へ動かすと戻り、「まだ見ていない部分には進めません」
   - チャプターを見終えると「視聴済み」。閉じて開き直すと続きから
   - 最後まで見ると「確認テストへ」が押せる
5. 自動テスト：`npm run db:test:rls`（他社の動画が見えない・時間の確認）、`TEST_BASE_URL=http://localhost:3005 npm run test:empty`（動画が0本・動画のない教材・動画が消えた配信でも画面が落ちない）

## 4. 注意

- 今ある2本（標的型メール・パスワード）は古い内容（3枚の版）から書き出したもので、DB の承認済みの版（10〜11枚）と中身が違います。確認用の会社にだけ `--allow-mismatch` で入れています。モニターで使う前に、承認済みの版から書き出し直します
- パスワードの動画は D社の社内規定を反映した版から書き出しています（D社は DB にない会社）
