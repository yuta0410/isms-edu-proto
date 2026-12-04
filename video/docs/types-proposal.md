# lib/types.ts への追加の提案（動画教材・Phase V）

動画側（`video/`）は `lib/types.ts` を変更しません。動画で使うために、本線で次の項目を `Slide` に追加してもらえると、
AI生成（T09）の出力から動画の見せ方を直接決められるようになります。追加されるまでは、動画側で次のように代わりの方法をとっています。

| 項目 | 型 | 意味 | 追加されるまでの代わり |
| --- | --- | --- | --- |
| `layout` | `"bullets" \| "flow" \| "compare"`（任意） | スライドの見せ方。箇条書き／手順の流れ／2つの比較 | 見出しの言葉から推測（「手順」「初動」「流れ」なら flow）。`video/data/layout-overrides.json` で上書きできる |
| `visual` | `string`（任意） | 図解の部品の指定（例：`phishing_mail`、`password_strength`、`mfa_flow`、`leak_routes`、`incident_report`） | なし（V05 の部品ができたら使う） |
| `emphasis` | `string[]`（任意） | 画面で強調する語（例：`["12文字以上"]`） | 社内規定の【】で囲まれた語を強調する |

`narration` は既存の項目をそのまま使います。

## 提案する型

```ts
export type SlideLayout = "bullets" | "flow" | "compare";

export interface Slide {
  title: string;
  bullets: string[];
  narration: string;
  /** 動画・スライドの見せ方。省略時は bullets */
  layout?: SlideLayout;
  /** 図解の部品の指定。省略時は図解なし */
  visual?: string;
  /** 画面で強調する語 */
  emphasis?: string[];
}
```

- すべて任意（`?`）なので、既存のデータと画面はそのまま動きます
- キーは snake_case の方針どおり（1語なのでそのまま）
- T09（AI生成）の Structured Output にも同じ3項目を入れ、AIがスライドごとに `layout` を選ぶようにします

## 自社規定の強調について

`constants/local-rules.ts` の `LocalRule.highlight` から、条番号（例：「第4条」）を正規表現で取り出しています。
規定の登録時に条番号を別の項目（例：`article: string | null`）として持つと、取り出しの誤りがなくなります。

```ts
export interface LocalRule {
  label: string;
  value: string;
  match: string[];
  highlight: string;
  /** 規定の条番号（例：第4条）。不明なら null */
  article?: string | null;
}
```

## 動画側の型

動画台本とタイムラインの型は `video/src/types.ts`（`LessonScript`・`LessonTimeline`）にあります。
受講画面（V07）でチャプター一覧を出すときは、`LessonTimeline.chapters`（`index`・`title`・`start`・`end`）を使ってください。
