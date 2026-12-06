# ISMS教育ツール 操作マニュアル動画（台本から自動で作る）

台本（`scripts/chNN.yaml`）どおりに手元の画面を自動で操作して録画し、テロップ・章カード・ナレーション（VOICEVOX No.7）を付けて書き出す。
画面が変わったら、台本を直して、その章だけ撮り直す。台帳は `docs/manual_tasks.md`。

## 必要なもの

- Node 24、ffmpeg／ffprobe（PATH）、インストール済みの Google Chrome（第15章の動画の再生に使う。chromium には H.264 がない）
- VOICEVOX エンジン（127.0.0.1:50021。研修動画 `video/` と同じ）。合成した声は `.work/tts/` に残り、同じ文は作り直さない
- 初回だけ `manual/` で `npm install` と `npx playwright install chromium`

## 使い方（`manual/` で）

```
node run.mjs build          # 録画用のビルド（.next を上書きする。終わったら本体で npm run build をして戻す）
node run.mjs check all      # 台本の検査
node run.mjs try ch07       # 早回しで操作だけ通す（選択子の確認。動画は作らない）
node run.mjs ch07           # ナレーション → 録画 → 書き出し（out/ch07.mp4）→ コンタクトシート（out/sheets/）
node run.mjs rerender ch07  # 録画し直さずに書き出し直す（テロップの文言・位置だけ直したとき）
node run.mjs join           # 通し（out/manual-full.mp4）・目次（chapters.md）・再生ページ（index.html）・配信用 dist/
node run.mjs clean          # サンプルデータ・パスワードのファイル（.work/run）を消す
```

録画と書き出しは1章ずつ（メモリが少ない PC のため）。章の前に空きメモリが 1.6 GB 未満なら止まる。

## 録画の環境（本物には一切つながない）

- 画面：`next start`（127.0.0.1:3210、NEXT_PUBLIC_DEMO_MODE=false）。DB は組み込みの Postgres（PGlite）で、`lib/seed.ts` が作るサンプルデータ（架空の会社・人・@example.test）。章ごとにサンプルデータの写しから起動し、章の後で止めて消す。RLS は本番と同じ app_user で効かせる
- 外のサービスの模擬（127.0.0.1:3211、`lib/preload.mjs`）
  - Claude API：決まった応答（教材・規定のルール・文字起こし）を数秒かけて返す
  - Resend：送らずに章ごとのファイルに残す（録画用のビルドだけで動く取り込み。`lib/email/send.ts`）
  - 動画の書き出し（Cloud Run）：待ち → 書き出し中 → 完了。見本の MP4（`video/out/password-mfa--d.mp4`）を模擬の R2 に置く
  - R2：手元のメモリ上に保存・配信
- .env* の項目はすべて空で上書きし、鍵は録画のたびに乱数で作る。パスワード・受講リンクもサンプルデータを作るたびに乱数（`.work/run/secrets.json`、全章の後で消す）。画面には伏せ字だけが映る

## 安全の仕組み

- 開くのは 127.0.0.1 だけ。外部への GET 以外の通信・外部ページへの移動・ログアウト（サインアウトの通信・ログアウトのボタン・ログインの印の消失）を検知したら録画を止める
- 確認のダイアログは、台本に `confirm: ok` がある手順だけ OK を押す。それ以外のダイアログが出たら止める
- 通信先の一覧は `.work/chNN/log.json` に残す

## 台本の書き方（忠英建設の manual/ からの追加分）

- `part`（部）・`intro_narration`・`points_narration` は必須。小見出し（`section`）ごとに `narration` が必須
- ナレーションが手順より長いときは、次の小見出しの前で待つ（字幕はそのまま）
- `login: oem | admin | none`、`goto: "{link:yamada}" | "{invite}" | "{mail:件名の一部}"`
- `type: { selector, secret: oem }`（パスワード欄にだけ入れられる）、`wait_for`、`answer_quiz`、`setup: true`（準備の手順を動画から切る）、`browser: chrome`
- 声を替える：`VOICE_CONFIG_JSON={"speaker_name":"…","style_name":"…","credit":"VOICEVOX:…"}`
