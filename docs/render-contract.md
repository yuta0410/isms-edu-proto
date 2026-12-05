# 動画の書き出し：アプリと書き出し用のサーバーの受け渡しの決まり

アプリ（本線）と、書き出し用のサーバー（`video/worker/`。動画の担当が作る）のあいだの受け渡しの形を決める。
**このファイルは本線が書く。動画の担当は読むだけ**（変えたいときは本線に依頼する）。

- 形の版：`contract_version = 1`（形を変えたら上げる）
- 型の定義（本線）：`lib/render/contract.ts`。流れ：`lib/render/service.ts`。DB：`db/migrations/0017_render_jobs.sql`
- 2026-12-06 作成
- 変更の記録：2026-12-06 サーバーの 429 は「失敗」でなく順番待ちとして扱い、自動で依頼し直す（§1・§4。サーバー側の変更は不要）
- 変更の記録：2026-12-06 完了の知らせに `x-vercel-protection-bypass` ヘッダーを追加（設定 `VERCEL_PROTECTION_BYPASS` があるときだけ。§2・§3）。**動画の担当は対応をお願いします**（形の版は 1 のまま。ヘッダーを足すだけで本文は変わらない）

## 全体の流れ

1. 管理者が「動画にする」を押す（教材ライブラリの「動画」、または「教材をつくる」で「動画」「スライドと動画」を選んで承認）
2. アプリが DB に依頼を作る（`render_jobs`。状態は「待ち」）。会社の管理者はプランの「動画の生成」が必要。1社で同時に書き出すのは1本まで
3. アプリ → サーバー：`POST {RENDER_WORKER_URL}/render`。サーバーはすぐ **202** を返し、裏で書き出す。アプリは 202 を受けたら「書き出し中」、それ以外の応答・つながらないときは「失敗」にする
4. サーバーは MP4 を R2 の指定の場所に置き、`callbackUrl` に完了（または失敗）を知らせる
5. アプリは署名を確かめ、R2 に動画があること（大きさが知らせと同じ）を確かめてから、`course_videos` に登録し、依頼した人にメールを送る

**AI は使わない**：動画は承認した版（スライドの文章・ナレーションの台本・チャプター）だけから作る。スライドと動画で別々に AI で生成しない。

## 1. アプリ → サーバー：書き出しの依頼

```
POST {RENDER_WORKER_URL}/render
Authorization: Bearer {RENDER_WORKER_SECRET}
Content-Type: application/json
```

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `contract_version` | number | `1` |
| `jobId` | string（UUID） | 依頼の ID。知らせに同じ値を入れる |
| `tenantId` | string（UUID）／null | 会社の ID。OEM・運営の依頼は null（全社共通の動画になる） |
| `courseVersionId` | string（UUID） | 教材の版の ID |
| `contentHash` | string（16進64文字） | 承認した版の中身の SHA-256。同じハッシュなら同じ中身 |
| `lesson` | object | 教材の中身（下の表） |
| `voice` | object | ナレーションの声。`video/data/voice.json` と同じ形（`provider`・`speaker_name`・`style_name`・`speed`・`pitch`・`intonation`・`credit`） |
| `output` | `{ bucket, key }` | MP4 を置く R2 のバケットと鍵。鍵は `videos/<会社の ID か shared>/<版の ID>/<jobId>.mp4` |
| `callbackUrl` | string | 完了を知らせる URL（`https://<アプリ>/api/render/callback`） |

`lesson`（`video/src/types.ts` の `SourceCourse` と同じ形。足した項目は `chapters`・`public_sources`・`policy`）：

| 項目 | 中身 |
| --- | --- |
| `id` | 動画の ID の元（例 `c-1a2b3c-v2--smart-flow`） |
| `title`・`description`・`estimated_minutes`・`keyword` | 教材の題名・説明・所要時間（分）・テーマ |
| `slides[]` | `{ title, bullets[], narration, layout?, visual?, emphasis? }`。`narration` がナレーションの台本 |
| `quiz[]` | `{ question, options[] }`（問題数の読み上げ用。**正解・解説は渡さない**） |
| `chapters[]` | `{ index, title }`。はじめに（0）→ スライドごと（1〜）→ まとめ。`buildScript.ts` と同じ並び |
| `public_sources[]` | 出典の表示（例「IPA『情報セキュリティ6か条』（URL）を基に作成」）。クレジットの場面に出してほしい |
| `policy` | 今は常に `null`（社内規定の内容はスライドの文章に入っている） |

サーバーの応答：受け付けたら **202**（本文なしでよい）。鍵が違えば 401。アプリは 15 秒待って応答がなければ「失敗」にする。

**429（同時に書き出せる上限）**：アプリは「失敗」にせず「待ち」のまま**順番待ち**にし、`Retry-After`（秒。30〜600 に収める。なければ120）のあとで**同じ本文（同じ jobId）**をもう一度送る。依頼し直すのは、2分ごとの定期実行（`/api/cron/render-retry`）と、管理画面の動画の画面の読み直し。順番待ちが `RENDER_RETRY_MAX`（既定10回）を超えたら「失敗」にする。管理画面には「順番待ち（n回目・hh:mm ごろ自動で依頼し直します）」と出す。202・429 以外（400・413・503 など）は「失敗」。

## 2. サーバー → アプリ：完了・失敗の知らせ

```
POST {callbackUrl}
Content-Type: application/json
X-Render-Signature: sha256=<本文の HMAC-SHA256（鍵 RENDER_CALLBACK_SECRET）の16進>
```

| 項目 | 型 | 中身 |
| --- | --- | --- |
| `jobId` | string（UUID） | 依頼の ID |
| `status` | `"succeeded"`／`"failed"` | 結果 |
| `durationSec` | number／null | 動画の長さ（秒。0 より大きく 7200 以下）。完了なら必須 |
| `sizeBytes` | number／null | MP4 の大きさ（バイト）。完了なら必須。R2 の大きさと合わなければアプリは失敗として記録する |
| `renderSeconds` | number／null | 書き出しにかかった時間（秒）。料金の見込みに使う |
| `chapters` | `{ index, title, start, end }[]`／null | チャプターの時刻（秒）。完了なら必須（1〜100個。`end` は動画の長さ以下） |
| `error` | string／null | 失敗の内容（500文字まで。管理者の画面とメールに出る。個人の情報・鍵を入れない） |

- **Vercel の Preview の保護を通す**：サーバーの設定 `VERCEL_PROTECTION_BYPASS` がある場合は、知らせにヘッダー `x-vercel-protection-bypass: <その値>` を付ける（ない場合は付けない）。Preview は Vercel の保護（ログインが必要）がかかっていて、付けないと知らせが 401 で届かない。本番には保護がないので、本番のサーバーには設定しない。値はログ・エラーの文に出さない（2026-12-06 追加）
- 署名は**送った本文そのもの**（バイト列）から計算する。アプリは並べ直さずに確かめる
- 任意：R2 のオブジェクトのメタデータ `x-amz-meta-sha256` に MP4 の SHA-256 を付けると、アプリが読み直さずに済む（ないときはアプリが R2 から読んで計算する）
- アプリの応答：記録したら 200 `{ ok: true, applied: true }`。同じ `jobId` の2回目以降は 200 `{ ok: true, applied: false }`（何もしない）。署名の誤り 401、形の誤り 400、知らない `jobId` 404。**5xx のときだけ、間をあけて送り直してよい**
- 知らせが来ないまま `RENDER_TIMEOUT_MINUTES`（既定120分）を過ぎた依頼は、その会社の次の依頼のときに「時間切れ」の失敗になる

## 3. 設定（環境変数）

| 名前 | 置き場所 | 中身 |
| --- | --- | --- |
| `RENDER_WORKER_URL` | アプリ | サーバーの URL（https。手元の確認だけ http://localhost） |
| `RENDER_WORKER_SECRET` | アプリ・サーバー | 依頼の Bearer の鍵（16文字以上の乱数） |
| `RENDER_CALLBACK_SECRET` | アプリ・サーバー | 知らせの署名の鍵（16文字以上の乱数。上とは別の値） |
| `RENDER_CALLBACK_URL` | アプリ（任意） | 知らせの宛先を変えるとき（Preview の保護を通すときなど）。既定は `{アプリの URL}/api/render/callback` |
| `RENDER_TIMEOUT_MINUTES` | アプリ（任意） | 時間切れまでの分（5〜1440。既定120） |
| `RENDER_COST_USD_PER_HOUR` | アプリ（任意） | 書き出し1時間あたりの料金の見込み（ドル。既定 0.63＝Cloud Run Jobs 8 vCPU・16 GiB の目安）。API 使用量の画面に使う |
| `RENDER_RETRY_MAX` | アプリ（任意） | 429 のときに依頼し直す回数の上限（1〜100。既定10） |
| `VERCEL_PROTECTION_BYPASS` | サーバー（Preview とつなぐときだけ） | Vercel の Protection Bypass for Automation の合言葉。知らせのヘッダー `x-vercel-protection-bypass` に付ける。作り方は [operations.md の「10. Preview の保護を通す合言葉」](operations.md#10-preview-の保護を通す合言葉動画の書き出し用) |
| R2 の書き込みの鍵 | サーバー | `output.key` に置くため。アプリの R2 の鍵とは別の、書き込みだけの鍵にするのがよい |

鍵の値はログ・知らせの `error` に出さない。

## 4. 状態と記録

- 依頼：`render_jobs`（1回の依頼につき1行。変えない）
- 状態：`render_job_events` に追記（待ち `queued` → 書き出し中 `rendering` → 完了 `succeeded`／失敗 `failed`）。今の状態は最後の行
- 順番待ち：`queued` のまま `attempt`（何回目）・`retry_at`（次に依頼し直す時刻）・`payload`（送る本文。最初の1回だけ）を持つ記録を足す（0018）
- 完了したら `course_videos` に登録（同じ版・同じ会社の動画は新しい動画に差し替え。古い MP4 は R2 に残す）
- 新しい版が承認されると、古い版の動画には管理画面で「内容が古い」を出す（受講中の配信は古い版のまま動画も古い版）
