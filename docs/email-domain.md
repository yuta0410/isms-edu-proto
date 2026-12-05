# メールの送信元（E&N のドメイン）

運営者が株式会社イーアンドエヌになったため、案内メールの送信元を `no-reply@smartflow-design.com` から **`no-reply@e-and-n.co.jp`** に変える。

## 決めたこと

- 送信ドメインは **e-and-n.co.jp**（サブドメインは作らない）。差出人は `no-reply@e-and-n.co.jp`
  - サブドメイン（例：`mail.e-and-n.co.jp`）も検討した。Resend は社内メールと評判を分けるためにサブドメインを勧めているが、検討の結果 e-and-n.co.jp に決定した
- 送信の地域は東京（ap-northeast-1）
- Resend の「受信を有効にする」は **OFF のまま**（社内の Google のメールに影響させないため）

## 今の状態（2026-12-05 夕方）

| 項目                                                        | 状態                                                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Resend へのドメインの追加                                   | 済み（e-and-n.co.jp、東京）                                                                               |
| DNS（XServer ビジネス）へのレコードの追加                   | 済み（下の4件）                                                                                           |
| Resend の確認                                               | 済み（新しいドメインからのテスト送信が Resend に受け付けられた）                                          |
| アプリの既定の送信元（`lib/email/send.ts`・`.env.example`） | `no-reply@e-and-n.co.jp` に変更済み                                                                       |
| 新しいドメイン用の API キー                                 | 済み（運営が Vercel の Preview・Development に別々のキーを登録）                                          |
| `.env.local`・Vercel の `MAIL_FROM_ADDRESS`                 | `no-reply@e-and-n.co.jp` に変更済み（Preview・Development。`.env.local` は `vercel env pull` の値で更新） |

DNS に追加したレコード（値は Resend の画面のとおり）：

| 種類  | 名前                | 値                           | 役割                                                                                             |
| ----- | ------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------ |
| CNAME | `send`              | `send.forge.rmta.net`        | 送信の経路（Return-Path。届かなかったメールの知らせを Resend が受ける）                          |
| CNAME | `rsend`             | `rsend-apne1.forge.rmta.net` | Resend の東京の送信設備につなぐもの（細かい役割は Resend の画面の説明による）                    |
| TXT   | `resend._domainkey` | （Resend が作った公開鍵）    | DKIM（なりすまし防止の署名）                                                                     |
| TXT   | `_dmarc`            | `v=DMARC1; p=none;`          | DMARC（SPF・DKIM に失敗したメールの扱いの宣言。`p=none` は「何もしない」で、届き方は変わらない） |

- レコードはすべて `send.〜`・`rsend.〜`・`resend._domainkey.〜` などに付くので、`info@e-and-n.co.jp` など**今のメールの MX・SPF は変えていない**
- `_dmarc` は e-and-n.co.jp 全体（Google のメールを含む）に効く。`p=none` のあいだは届き方に影響しない。厳しくする（`quarantine`・`reject`）のは、Google のメールも含めて SPF・DKIM が通っていることを確かめてから

## 残りの手順

| #   | やること                                                                                                                                                                                                            | 担当       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | Resend の画面で e-and-n.co.jp が「Verified」になるのを待つ（多くは15分以内、最長72時間）。72時間たっても通らなければ「Restart verification」                                                                        | 運営       |
| 2   | Resend で新しい API キーを作る（権限は Sending access、ドメインは e-and-n.co.jp だけ）。`.env.local` と Vercel（Preview・Development）の `RESEND_API_KEY` を入れ替える（キーは画面に出さずに登録）                  | 運営       |
| 3   | `.env.local` と Vercel の `MAIL_FROM_ADDRESS` を `no-reply@e-and-n.co.jp` にする（または消して既定値を使う）                                                                                                        | 運営・開発 |
| 4   | 済み（2026-12-05 18:50、確認用の宛先に1通）。受信箱で届いたこと、ヘッダーで SPF・DKIM・DMARC が pass になっていることを運営が確かめる。届いたメールのヘッダーで SPF・DKIM・DMARC が pass になっていることを確かめる | 開発       |
| 5   | 問題なければ、古いキー（smartflow-design.com 用）を Resend で無効にする                                                                                                                                             | 運営       |

- 本番の環境変数（Production）への登録は、本番作業（T24）の確認のあとに行う
