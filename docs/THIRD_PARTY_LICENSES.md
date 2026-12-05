# 追加したライブラリのライセンス

モニター提供・販売に使うため、無料で商用利用できるライセンスのものだけを追加する。追加したらここに記録する。

| ライブラリ | 版 | ライセンス | 用途 | 追加 |
| --- | --- | --- | --- | --- |
| [pptxgenjs](https://github.com/gitbrent/PptxGenJS) | 4.0.1 | MIT（Copyright (c) 2015-2022 Brent Ely） | 教材を PPTX（PowerPoint）に書き出す（`lib/export/pptx.ts`、ブラウザで実行） | T14（2026-12-05） |
| [pdfkit](https://github.com/foliojs/pdfkit) | 0.21.0 | MIT（Copyright (c) 2014 Devon Govett） | 証跡 PDF をサーバーで作る（`lib/export/evidence-pdf.ts`） | T15（2026-12-05） |
| [qrcode](https://github.com/soldair/node-qrcode) | 1.5.4 | MIT（Copyright (c) 2012 Ryan Day） | 証跡 PDF に検証用の QR コードを描く | T15（2026-12-05） |
| @types/pdfkit・@types/qrcode | 0.17.7・1.5.6 | MIT | 型定義（開発時だけ） | T15（2026-12-05） |
| [remotion](https://www.remotion.dev/)・@remotion/player・@remotion/media | 4.0.546 | Remotion License（個人・従業員3人以下の会社は無料。4人以上の会社は Company License が必要。詳しくは `video/licenses/remotion*.md`） | 管理画面の動画のプレビュー（V06）と、受講画面の動画の部品（V07） | V06・V07（2026-12-05） |

pptxgenjs が使うライブラリ（自動で入るもの）：

| ライブラリ | ライセンス | メモ |
| --- | --- | --- |
| jszip | MIT または GPL-3.0-or-later（どちらかを選べる） | MIT として利用する |
| image-size 1.x | MIT | 画像の大きさを読む。npm audit で「特殊な画像形式で処理が止まる」警告あり（中程度）。教材の書き出しでは画像を使わず、利用者がアップロードした画像も読まないため影響なし |
| https 1.0.0 | ISC | 中身のない空のパッケージ |

MIT ライセンスは、著作権表示とライセンス文を残せば商用利用・改変・再配布ができる（`node_modules/pptxgenjs/LICENSE` に原文）。

pdfkit・qrcode が使うライブラリ（fontkit・linebreak・png-js・fflate・@noble/hashes・@noble/ciphers・dijkstrajs・pngjs・yargs など）もすべて MIT。はじめ pdf-lib（MIT）を試したが、日本語フォントの使う文字だけを埋め込む処理で文字が欠けたため外した。

## フォント

| フォント | ライセンス | 用途 | 追加 |
| --- | --- | --- | --- |
| [Noto Sans JP](https://fonts.google.com/noto/specimen/Noto+Sans+JP)（400・500・700） | SIL Open Font License 1.1 | 管理画面の動画のプレビュー（`next/font/google` がビルドのときに取り込み、アプリから配る） | V06（2026-12-05） |
| [BIZ UDゴシック](https://github.com/googlefonts/morisawa-biz-ud-gothic)（Regular・Bold） | SIL Open Font License 1.1（Copyright 2022 The BIZ UDGothic Project Authors） | 証跡 PDF の日本語（`assets/fonts/`、ライセンス文は `assets/fonts/OFL.txt`） | T15（2026-12-05） |

SIL OFL 1.1 は、商用利用・PDF への埋め込み・同梱ができる。フォントファイルだけを単体で販売することはできない。PDF には使った文字だけを埋め込む。
