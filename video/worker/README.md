# 書き出し用のサーバー（Cloud Run・V08 の本番化）

アプリ（本線）から頼まれて研修動画を書き出し、Cloudflare R2 に置くサーバーです。中身は手元の書き出し（`npm run lesson`）と同じ流れで、VOICEVOX エンジン（CPU 版 0.26.2）と Remotion を1つのコンテナに入れています。

```
本線（Vercel）──POST /render──▶ 受付（Cloud Run サービス render-api）── 依頼を R2 に記録、202 を返す
                                        │ Cloud Run Jobs を起動
                                        ▼
                                書き出し（Cloud Run Jobs render-job）
                                 VOICEVOX → 台本・ナレーション → Remotion → ffmpeg（音量・チャプター）
                                 → R2 に MP4・chapters.json → callbackUrl に結果を POST
```

開発用の受付の URL：`https://render-api-480834588544.asia-northeast1.run.app`（プロジェクト isms-edu-render・東京）
本番用の受付の URL：`https://render-api-prod-480834588544.asia-northeast1.run.app`（同じプロジェクト・東京。§4b）

## 1. 受け渡しの決まり

**本線の [docs/render-contract.md](../../docs/render-contract.md)（contract_version 1）が正**です。ここには、こちらで足したことと、決まりの読み方だけを書きます。

| 項目 | このサーバーでの扱い |
| --- | --- |
| 依頼 `POST /render` | Bearer を確かめ、形を確かめて、R2 に記録しジョブを起動したら `202 {"jobId","status":"queued"}` |
| 同じ `jobId` がもう一度来た | 書き出さずに `202 {…,"duplicate":true}`。終わっていれば、結果をもう一度 callbackUrl に送る |
| 声 `voice` | 依頼の値で読み上げる（本線が DB に残す声と同じにするため）。`data/voice.json` と同じ形 |
| 出典 `lesson.public_sources` | 最後のクレジットの場面に「出典」として出す（5つ以上は文字を小さく） |
| `lesson.chapters` | 読むが使わない（チャプターは台本から作る。並びは本線と同じ：はじめに → スライドごと → まとめ） |
| `lesson.policy` | null でなければ断る |
| 書き出し先 | `output.key` に MP4（メタデータ `x-amz-meta-sha256` に MP4 の SHA-256）。同じ場所の `.chapters.json` にチャプター。すでにあれば上書きせず失敗にする |
| 結果の知らせ | `X-Render-Signature: sha256=<16進>`。設定 `VERCEL_PROTECTION_BYPASS` があれば `x-vercel-protection-bypass` も付ける。5xx・つながらないときだけ、5秒・10秒あけて3回まで |
| 失敗 | `status: "failed"` と `error`（500字まで）。途中でコンテナが止まった（時間切れ・メモリ不足）ときは知らせを送れないので、本線の時間切れ（`RENDER_TIMEOUT_MINUTES`）で失敗になる |

決まりにない、こちらで足したもの：

- `400`（形の誤り。理由は `error`）／`413`（1MB を超える）／`429`（同時に動く書き出しが上限 `MAX_RUNNING`。`Retry-After: 120`）／`503`（ジョブを起動できなかった。同じ jobId で送り直せる）。本線は 202 以外を「失敗」として扱う
- `GET /render/<jobId>`（同じ Bearer）：`{ jobId, status: queued|running|succeeded|failed, receivedAt, startedAt, finishedAt, execution, result, callback }`
- `GET /health`：生存確認（`/healthz` は Cloud Run が使うので届かない）
- `output.chaptersKey`・`output.posterKey`（任意）：chapters.json の場所を変える・表紙（2.5秒目の PNG）を作る
- R2 の `render-jobs/<jobId>/request.json`・`state.json`：依頼と状態（二重に書き出さないための記録。`STATE_BUCKET`）。`request.json` は `If-None-Match: *` で書くので、同じ jobId が同時に2回来ても1回だけ通る

## 2. Cloud Run の構成

### サービス（常に CPU を割り当てる）とジョブの比較

| | A. サービスだけ（202 のあとも CPU を割り当てる） | B. 受付のサービス＋ジョブ（採用） |
| --- | --- | --- |
| 費用 | 書き出しの時間＋使い終わってから止まるまで（最大15分）も課金。8 vCPU・16GiB なら止まるまでの待ちだけで1回あたり最大約 $0.16 | 書き出しの時間だけ。受付は小さく、リクエストのあいだだけ |
| 確実さ | 202 を返したあと、リクエストのない状態で長い処理を続けると、途中で止められることがある | ジョブは最大24時間まで動ける（ここでは60分に設定） |
| 作りやすさ | 1つで済む | 受付からジョブを起動する数十行が増える。同じイメージを2通りに使う |
| 同時に動く数 | サービスの最大台数で決まる | 受付が動いている実行を数え、`MAX_RUNNING` を超えたら 429 |

→ **B を採用**。書き出しは数分かかるので、止まるおそれがなく、待ち時間に課金されない方を選んだ。

### 設定（deploy.sh）

| | 受付 `render-api` | 書き出し `render-job` |
| --- | --- | --- |
| リージョン | asia-northeast1（東京） | 同じ |
| CPU・メモリ | 1 vCPU・512MiB | 8 vCPU・16GiB（Remotion の同時実行 6・区間に分けない） |
| 時間の上限 | 1リクエスト 60秒 | 1回 60分。失敗しても繰り返さない（二重に書き出さない） |
| 台数 | 0〜2台（使わないときは0台） | 同時に2本まで（MAX_RUNNING） |
| 認証 | Cloud Run の認証は外し、Bearer で確かめる（本線は Vercel から呼ぶため） | 外からは呼べない（受付のサービスアカウントだけが起動できる） |
| サービスアカウント | render-api：秘密を読む・ジョブの起動と一覧 | render-job：R2 の鍵・結果の署名の鍵を読む |

### 環境変数

| 名前 | 使う所 | 内容 |
| --- | --- | --- |
| `RENDER_WORKER_SECRET` | 受付 | 依頼の Bearer（Secret Manager `render-worker-secret`） |
| `RENDER_CALLBACK_SECRET` | 両方 | 結果の署名（Secret Manager `render-callback-secret`） |
| `VERCEL_PROTECTION_BYPASS` | 両方 | Preview とつなぐときだけ。Secret Manager に `vercel-protection-bypass` を作ると deploy.sh が渡す。本番用には入れない |
| `R2_ACCESS_KEY_ID`・`R2_SECRET_ACCESS_KEY` | 両方 | R2 の鍵（Secret Manager。開発用は isms-edu-dev だけを読み書きできる鍵 isms-edu-dev-app） |
| `R2_ENDPOINT`・`STATE_BUCKET` | 両方 | R2 の接続先・依頼と状態を置くバケット |
| `ALLOWED_BUCKETS` | 受付 | 書き出してよいバケット（カンマ区切り） |
| `CALLBACK_ALLOWED_HOSTS` | 受付 | 結果を送ってよい送り先（`.vercel.app` のように . で始めるとその下すべて） |
| `MAX_RUNNING` | 受付 | 同時に動かす書き出しの上限 |
| `ENABLE_TEST_CALLBACK` | 受付 | `1` なら確認用の受け取り口 `POST /_test/callback`（署名を確かめてログに出す）。開発用の確認のときだけ |
| `RENDER_CONCURRENCY`・`RENDER_CHUNK_FRAMES`・`RENDER_STILLS` | 書き出し | Remotion の同時実行数・区間の長さ・作る静止画 |

声を変えるとき：本線の `RENDER_VOICE`（lib/render/contract.ts）と `video/data/voice.json` を両方直す（依頼の voice がそのまま使われる）。手元の書き出しだけなら `VOICE_CONFIG_JSON`（例 `{"speaker_name":"冥鳴ひまり","style_name":"ノーマル","credit":"VOICEVOX:冥鳴ひまり"}`）でも変えられる。

## 3. 費用の見込み（開発用で測った値）

Cloud Run Jobs の料金（東京は Tier 1）：vCPU 1秒 $0.000018、メモリ 1GiB・1秒 $0.000002（[料金表](https://cloud.google.com/run/pricing)。使う前に最新の値を確かめる）。

| | 値 |
| --- | --- |
| 1本（標的型メール・3分17秒）の実行時間 | 約 365〜370秒（VOICEVOX の起動・ナレーション35区切り・書き出し約235秒・音量の調整約49秒・R2 へ置く） |
| 1秒あたり | 8 × 0.000018 ＋ 16 × 0.000002 ＝ $0.000176 |
| **1本あたり** | 約 **$0.065（1ドル160円で約10円）** |
| 1時間あたり（本線の `RENDER_COST_USD_PER_HOUR`） | 約 **$0.63**（本線の既定 0.32 は 4 vCPU・8GiB の値なので、この構成なら 0.63 にする） |
| 受付 | 1回数百ミリ秒・0台まで減る。ほぼ0円 |
| そのほか | コンテナを作るとき（Cloud Build・1回3〜4分）、イメージの保管（Artifact Registry）、ログ。無料の枠を超えた分だけ |

10分の教材なら、書き出しは長さにほぼ比例して1本 約 $0.2（約30円）の見込み。

## 4. 置き方（開発用）

```
gcloud auth login                                  # 運営の Google アカウント
bash video/worker/deploy.sh setup                  # リポジトリ・サービスアカウント・Secret Manager
bash video/worker/deploy.sh secrets                # 秘密の値（R2 は本線の .env.local から。表示しない）
TAG=<タグ> bash video/worker/deploy.sh build       # Cloud Build でコンテナを作る（手元では作らない）
TAG=<タグ> CALLBACK_ALLOWED_HOSTS=.vercel.app bash video/worker/deploy.sh deploy   # ジョブと受付を置く
```

- 開発用は本番の R2・DB には向けない（deploy.sh は開発用のバケットでなければ止まる）。本番用は `STAGE=prod`（§4b）
- 本線が使う値：受付の URL（`RENDER_WORKER_URL`）と、Secret Manager の `render-worker-secret`・`render-callback-secret`。`gcloud secrets versions access latest --secret <名前>` の出力を Vercel の環境変数に直接入れる（画面やチャットに貼らない）
- Preview とつなぐとき：Vercel の Protection Bypass の合言葉を `printf '%s' "<値>" | gcloud secrets create vercel-protection-bypass --data-file=- --replication-policy=user-managed --locations=asia-northeast1` で入れてから deploy を流し直す

## 4b. 本番用（2026-12-06 設置）

開発用とは別のサーバー・サービスアカウント・鍵で動かす。イメージは開発用と同じもの（今は `worker:dev-3`）を使う。

| | 開発用 | 本番用 |
| --- | --- | --- |
| 受付（Cloud Run サービス） | `render-api` | `render-api-prod` |
| 書き出し（Cloud Run Jobs） | `render-job` | `render-job-prod` |
| 受付の URL（本線の `RENDER_WORKER_URL`） | `https://render-api-480834588544.asia-northeast1.run.app` | `https://render-api-prod-480834588544.asia-northeast1.run.app` |
| サービスアカウント | `render-api`・`render-job` | `render-api-prod`・`render-job-prod` |
| 書き出し先・状態の記録（`ALLOWED_BUCKETS`・`STATE_BUCKET`） | `isms-edu-dev` | `isms-edu-prod` だけ |
| 結果の送り先（`CALLBACK_ALLOWED_HOSTS`） | `.vercel.app`（Preview） | `isms-academy.vercel.app` だけ |
| 確認用の受け取り口（`ENABLE_TEST_CALLBACK`） | 確認のときだけ | 使わない（常に 0） |
| Preview の合言葉（`VERCEL_PROTECTION_BYPASS`） | あり | **入れない** |
| 構成 | 受付 1 vCPU・512MiB・0〜2台／書き出し 8 vCPU・16GiB・60分・繰り返しなし・同時に2本 | 同じ |

Secret Manager（isms-edu-render・東京）の名前：

| 中身 | 開発用 | 本番用 |
| --- | --- | --- |
| R2 のアクセスキー ID | `r2-access-key-id` | `r2-prod-access-key-id`（鍵 isms-edu-prod-render。isms-edu-prod だけを読み書きできる） |
| R2 のシークレット | `r2-secret-access-key` | `r2-prod-secret-access-key` |
| 依頼の Bearer（本線の `RENDER_WORKER_SECRET`） | `render-worker-secret` | `render-worker-secret-prod` |
| 結果の署名（本線の `RENDER_CALLBACK_SECRET`） | `render-callback-secret` | `render-callback-secret-prod` |

本線（Vercel の Production）に登録する値：`RENDER_WORKER_URL`＝上の本番用の URL、`RENDER_WORKER_SECRET`・`RENDER_CALLBACK_SECRET`＝`gcloud --project isms-edu-render secrets versions access latest --secret render-worker-secret-prod`（`render-callback-secret-prod`）の出力を `vercel env add <名前> production --sensitive` に直接渡す（画面やチャットに出さない）。

置き方（何度実行してもよい）：

```
# 先に本番の R2 の鍵を Secret Manager の r2-prod-access-key-id・r2-prod-secret-access-key に入れておく（値は標準入力から）
STAGE=prod bash video/worker/deploy.sh setup              # サービスアカウント render-api-prod・render-job-prod
STAGE=prod bash video/worker/deploy.sh secrets            # Bearer・署名の鍵を本番用に乱数で作る（あれば変えない）。R2 の鍵がなければ止まる
STAGE=prod TAG=dev-3 bash video/worker/deploy.sh deploy   # ジョブと受付を置く（書き出し先・送り先は固定で変えられない）
```

設置のときに確かめたこと（書き出しはしていない）：`/health` が 200、鍵なし・開発用の鍵の依頼が 401、書き出し先が isms-edu-dev・送り先が Preview の依頼が 400、正しい鍵の依頼が 202（状態の記録をあらかじめ置いた確認用の jobId で、重複として受け付けさせた。記録は確認後に削除）、`render-job-prod` の実行は0回。本番の R2 の鍵が isms-edu-dev では 403 になることも確認。

## 5. 確かめ方

```
npm run test:worker                                  # 受け渡しの決まり（依頼の確認・認証・署名）
node worker/sample-request.ts phishing --job=<UUID> --bucket=isms-edu-dev \
  --callback=https://<受付のホスト>/_test/callback --source=ipa_10threats > req.json   # 確認用の依頼（constants の教材から）
```

依頼を送ったら `GET /render/<jobId>` で状態を見る。確認用の受け取り口に届いた結果（署名が正しいか）は Cloud Logging の render-api のログに出る（`ENABLE_TEST_CALLBACK=1` のとき）。
