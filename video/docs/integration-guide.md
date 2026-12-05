# 動画部品を本線に組み込む手順（V06・V07）

本線（Next.js）の担当の Claude 向けの手順書です。`video/` 側の部品はできています。本線のファイル（app/・components/・lib/・db/・package.json・tsconfig.json・next.config.ts）の変更は、この手順書に沿って本線側で行ってください。

- 再生方式の比較と結論：`video/docs/playback-options.md`（受講画面は MP4、管理画面のプレビューは Player）
- 動作の確認用ページ：`cd video && npm run player-demo` → http://localhost:3002（上がプレビュー、下が受講用の再生。イベントが画面に出る）

## 1. 部品の一覧

| 部品 | 読み込み元 | 使う場所 | Remotion を読み込むか |
| --- | --- | --- | --- |
| `LessonPreview` | `video/src/player/index.ts` | V06 管理画面の教材の確認・編集 | 読み込む（約340KB） |
| `LessonMp4Player` | `video/src/player/mp4.ts` | V07 受講画面（おすすめ） | 読み込まない（約3KB） |
| `LessonPlayer` | `video/src/player/index.ts` | V07 受講画面で Player 方式を試すとき | 読み込む |

すべて `"use client"` の部品です。サーバー部品（Server Component）から使うときは、クライアント部品の中で読み込みます。

## 2. 本線に入れる準備

### 2-1. パッケージ（V06 と、Player 方式を使う場合）

ルートで次を入れます。**`video/package.json` と同じ版に揃えてください**（違う版が混ざると Remotion が警告を出し、動かないことがあります）。

```
npm install --save-exact remotion@4.0.546 @remotion/player@4.0.546 @remotion/media@4.0.546 @remotion/google-fonts@4.0.546
```

受講画面で `LessonMp4Player` だけを使う段階では不要です（React しか使わない）。

### 2-2. tsconfig.json

`video/` の中のファイルは `import … from "./x.ts"` のように拡張子つきで読み合っています。本線から読み込むと型チェックの対象になるので、ルートの `tsconfig.json` の `compilerOptions` に次を足します（`noEmit: true` なので出力には影響しません）。

```json
"allowImportingTsExtensions": true
```

`"exclude": ["node_modules", "video"]` はそのままで構いません（読み込んだファイルだけが対象になります）。読み込みは `@/video/src/player/mp4` のように `@/` から書けます。

### 2-3. React・Remotion の二重読み込みに注意（手元の開発環境だけの問題）

手元の PC では `video/node_modules` があるため、`video/src` から読み込む `remotion` や `react` が `video/node_modules` の方に解決されることがあります（Vercel では `video/node_modules` がないので起きません）。App Router では Next.js が `react` を自前の版にそろえるので、通常は問題になりません。もし開発サーバーで「Invalid hook call」や「Remotion が2つある」という警告が出たら、`next.config.ts` に次を足してください。

```ts
turbopack: {
  root: projectRoot,
  resolveAlias: {
    remotion: "./node_modules/remotion",
    "@remotion/player": "./node_modules/@remotion/player",
    "@remotion/media": "./node_modules/@remotion/media",
    "@remotion/google-fonts": "./node_modules/@remotion/google-fonts",
  },
},
```

### 2-4. フォントと外部への通信

（2026-12-05 に変更）部品（`theme.ts`）は文字を読み込みません。書き出しと部品の確認用ページは `video/src/fonts.ts` で Noto Sans JP を Google Fonts から読み込み、本線のプレビューは `next/font/google` がビルドのときに取り込んだフォントをアプリの中から配り、`setVideoFont` で名前を渡します（`components/admin/lesson-video-preview.tsx`）。画面を開いたときに Google Fonts へは通信しません。MP4 方式も外部への通信はありません（MP4 の置き場所の R2 だけ）。

## 3. V06：管理画面のプレビュー

### 組み込む場所

教材の内容を確認・編集する画面（教材ライブラリから開く詳細・編集、AI 生成の結果の確認、承認の前の確認）。スライドの一覧の横か上に置きます。

### 受け渡すデータ

```tsx
"use client";
import dynamic from "next/dynamic";
// Remotion は大きいので、プレビューを開いたときだけ読み込む
const LessonPreview = dynamic(() => import("@/video/src/player/index").then((m) => m.LessonPreview), {
  ssr: false,
  loading: () => <div className="aspect-video bg-muted" />,
});

<LessonPreview
  course={course}            // lib/types.ts の Course をそのまま（編集中の内容でよい）
  policy={policy ?? null}    // 反映する社内規定（constants/local-rules.ts の PolicyProfile と同じ形）。なければ省略
/>
```

- `course` を変えるとすぐ作り直されます（編集中の内容をそのまま渡せばよい）。毎回新しいオブジェクトを渡すと毎回作り直すので、`useMemo` か `useDeferredValue` で入力中の再計算を抑えてください
- 音声はなく、長さは文字数からの見積もりです（右上に「仮の長さ（音声なし）」と出ます）。実際の長さはナレーションを作ると決まります
- 早送りの制限はありません。下にチャプター一覧が出ます（`showChapters={false}` で消せます）
- 使う項目：`id`・`title`・`description`・`slides[].title / bullets / narration / layout / visual`・`quiz.length`。`layout` は `bullets`・`flow`・`compare` のほか、`visual` があれば図解つきの画面になります（図解の名前は `video/src/visuals/Visuals.tsx` の `VISUALS`：`phishing_mail`・`incident_report`・`password_strength`・`mfa_flow`・`leak_routes`）

## 4. V07：受講画面の動画再生

### 組み込む場所

`components/learn/course-player.tsx`。教材が「動画形式」のときは、スライドを1枚ずつ表示する部分の代わりに動画を出し、最後まで見たら確認テストのボタンを出します。

### 受け渡すデータ

```tsx
"use client";
import { LessonMp4Player, type LessonVideoEvent } from "@/video/src/player/mp4";

<LessonMp4Player
  source={{
    src: video.url,               // MP4 の URL（置き場所は V08 / D7 で決める。下の「5. DB の変更の案」）
    chapters: video.chapters,     // out/<動画ID>.chapters.json の chapters（[{ index, title, start, end }]）
    duration: video.duration_sec, // 同じく total_seconds
    poster: video.poster_url,     // 任意。out/<動画ID>-start.png
  }}
  initialRanges={progress.video_ranges} // 前回までの視聴済みの範囲（続きから再生する）。初めてなら null
  onEvent={(e) => recordVideoAction(deliveryId, e)}  // サーバーアクションで保存（下の「イベントの形」）
  onComplete={() => setCanTakeQuiz(true)}            // すべてのチャプターを見終えたとき（1回だけ）
  progressIntervalSec={30}
/>
```

- **早送りの禁止**：「先頭から続けて見た位置」より 1 秒以上先へは移動できません（シークバー・チャプターの一覧のどちらでも）。戻るのは自由です。再生速度は 1 倍に固定です
- **チャプターの視聴済み**：そのチャプターの 95% 以上を通常の再生で見たら視聴済みです。一覧に ✓ が付き、まだ届いていないチャプターは押せません
- **続きから**：`initialRanges` を渡すと、見終わった位置から再生が始まります（最後まで見ていたら先頭から）

### イベントの形（`onEvent` に来るもの）

| type | いつ | 中身 |
| --- | --- | --- |
| `video_play` | 再生を始めた | `position`（秒） |
| `video_pause` | 止めた（最後まで再生したときは来ない） | `position`・`watched_seconds`（見た秒数の合計） |
| `video_progress` | 再生中に 30 秒ごと（`reason: "interval"`）、チャプターを見終えた（`"chapter"`・`chapter` に番号）、最後まで再生した（`"ended"`）、画面を離れる・タブを切り替える（`"leave"`） | `position`・`furthest`（続けて見た位置）・`ranges`（視聴済みの範囲 `[[開始, 終了], …]`）・`watched_seconds`・`chapters_done`（視聴済みのチャプター番号）・`completed`（全チャプターを見終えたか） |
| `seek_blocked` | まだ見ていない位置へ進もうとして戻した | `requested`・`position`。**保存は不要**（「まだ見ていない部分には進めません」と画面に出す用） |

チャプター番号は 0 始まりで、0 が「はじめに」、1〜スライド枚数がスライド、最後が「まとめ」です（chapters.json の `index`）。

### learning_events への保存の形

`learning_events.event_type` には `video_play`・`video_pause`・`video_progress` がすでにあるので、表の変更なしで保存できます。

| 項目 | video_play | video_pause | video_progress |
| --- | --- | --- | --- |
| `slide_index` | null | null | null（チャプターはスライドと番号がずれるので payload に入れる） |
| `duration_sec` | null | `watched_seconds` を丸めた値 | `watched_seconds` を丸めた値 |
| `payload` | `{ "position": 12.3, "video_sha256": "…" }` | `{ "position": 45.6 }` | `{ "reason": "chapter", "chapter": 1, "position": 67.9, "furthest": 67.9, "ranges": [[0, 67.9]], "chapters_done": [0, 1], "completed": false, "video_sha256": "…" }` |

- `video_sha256` は、受講者が見た MP4 のハッシュです（サーバー側で付ける。証跡 V09 で「どの版の動画を見たか」を示すため）
- 量の目安：3分の動画を1回見ると、30 秒ごとの報告 6 件＋チャプター 5 件＋再生・停止で 15 件ほど

### サーバーでの確認（確認テストに進めるか）

ブラウザの早送り禁止は、開発者ツールを使えば回避できます。確認テストへ進めるかどうかは、サーバー側でも次を確かめてください。

1. 送られてきた `ranges` を、その動画のチャプター（DB に保存した chapters）と照らして、全チャプターの 95% 以上が含まれているか（`video/src/player/watch.ts` の `chapterProgress` と同じ計算。SQL か TypeScript で再計算する）
2. 視聴済みの秒数の合計が、最初の `video_play` からの経過時間を大きく超えていないか（1 倍速で見たかの確認。例：経過時間 × 1.1 以下）
3. ブラウザから来た `completed` は使わない

## 5. DB の変更の案

本線の判断で調整してください（マイグレーションは本線で作成）。

### 5-1. 教材ごとの受講形式

```sql
-- 教材ごとに、スライド形式と動画形式のどちらで受講するか（管理者が設定）
alter table public.course_versions
  add column learning_mode text not null default 'slides' check (learning_mode in ('slides', 'video'));
```

承認した版ごとに決まるよう `course_versions` に置く案です。配信ごとに切り替えたいなら `deliveries` に置きます。

### 5-2. 書き出した動画（V08 と共通）

```sql
create table public.course_videos (
  course_version_id  uuid primary key references public.course_versions (id) on delete cascade,
  partner_id         uuid,             -- RLS 用（course_versions から自動コピー）
  tenant_id          uuid,
  storage_path       text not null,    -- MP4 の置き場所（Vercel Blob など。D7）
  poster_path        text,             -- 表紙の静止画
  sha256             text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  duration_sec       numeric(7, 3) not null,
  chapters           jsonb not null,   -- out/<動画ID>.chapters.json の chapters
  voice_credit       text,             -- 例：VOICEVOX:No.7（受講画面にも表示する。V03）
  render_seconds     integer,          -- 書き出し時間（費用の見積もり用。V08）
  rendered_at        timestamptz not null default now()
);
```

- 受講画面には `storage_path` から作った URL（期限つきの URL が望ましい）を渡します
- 教材を改訂したら新しい版の行を作り直します（V08）
- **クレジットの表示（V03 の残り）**：VOICEVOX の規約で、受講画面にも `voice_credit`（例：「VOICEVOX:No.7」）を表示してください。動画の最後にも出ています

### 5-3. 視聴の記録（受講者の書き込みは関数だけから）

T08 と同じく、受講者は表に直接書き込まず、関数だけから記録します。

```sql
-- 続きから再生するための、最新の視聴済みの範囲
alter table public.enrollments
  add column video_ranges jsonb not null default '[]'::jsonb,
  add column video_completed_at timestamptz;

-- 視聴ログを記録する（app.learner_record_slide と同じ作り：本人の受講記録か・配信中かを確かめる）
-- p_event_type：video_play / video_pause / video_progress
-- video_progress のときは ranges を enrollments.video_ranges に保存し、
-- course_videos.chapters と照らして全チャプター 95% 以上なら video_completed_at を入れる（サーバーで判定）
create function app.learner_record_video(
  p_delivery_id uuid, p_event_type text, p_position numeric, p_payload jsonb
) returns table (completed boolean) …;
```

- `app.learner_submit_quiz` は、受講形式が `video` のときは「全スライドを見たか」の代わりに `enrollments.video_completed_at is not null` を確かめるように変えます
- `ranges` の上限（例：200 区間）と、各値が 0〜動画の長さに収まることを関数の中で確かめます

## 6. 確認のしかた

1. `cd video && npm run player-demo` → http://localhost:3002 で、部品だけの動きを確かめる（早送りすると戻る・チャプターに ✓ が付く・イベントが画面の下に出る）
2. `cd video && npm test` で、視聴の記録の計算のテスト（6件）を流す
3. 本線に組み込んだら、受講画面で：シークバーを先へ動かすと戻る／チャプターを見終えると ✓／途中で閉じて開き直すと続きから／最後まで見ると確認テストのボタンが出る／learning_events に記録が残る
4. スマホ（T21）：iPhone・Android で再生できること、全画面で早送りしても戻ること

## 7. 動画を作り直すとき（参考）

教材を直したら `video/` で台本・ナレーション・書き出しをやり直します（`video/README.md`）。

```
cd video
npm run lesson -- password-mfa --policy=d     # 台本 → ナレーション（VOICEVOX が必要）→ MP4
```

出力は `video/out/<動画ID>.mp4`・`.chapters.json`・`.render.json`（ハッシュは `sha256sum` などで計算）。アップロードの自動化は V08 で行います。

## 8. 組み込みの結果（2026-12-05）

この手順書に沿って本線に組み込みました。実際の形と、計画から変えた点は `docs/video-lessons.md` にまとめています。

- 受講形式は教材ごとではなく**配信ごと**（`deliveries.learning_mode`）にしました。承認済みの版は変えられないため
- `course_videos` は版ごと・会社ごとに1本（会社の動画を優先）。置き場所は Cloudflare R2（D9）、アップロードは `npm run video:upload`
- 視聴の範囲は、受け付けた時刻からの経過時間を超えて進まないことを DB の関数で確かめます
