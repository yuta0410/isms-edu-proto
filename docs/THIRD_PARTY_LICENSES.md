# 追加したライブラリのライセンス

モニター提供・販売に使うため、無料で商用利用できるライセンスのものだけを追加する。追加したらここに記録する。

| ライブラリ | 版 | ライセンス | 用途 | 追加 |
| --- | --- | --- | --- | --- |
| [pptxgenjs](https://github.com/gitbrent/PptxGenJS) | 4.0.1 | MIT（Copyright (c) 2015-2022 Brent Ely） | 教材を PPTX（PowerPoint）に書き出す（`lib/export/pptx.ts`、ブラウザで実行） | T14（2026-12-05） |

pptxgenjs が使うライブラリ（自動で入るもの）：

| ライブラリ | ライセンス | メモ |
| --- | --- | --- |
| jszip | MIT または GPL-3.0-or-later（どちらかを選べる） | MIT として利用する |
| image-size 1.x | MIT | 画像の大きさを読む。npm audit で「特殊な画像形式で処理が止まる」警告あり（中程度）。教材の書き出しでは画像を使わず、利用者がアップロードした画像も読まないため影響なし |
| https 1.0.0 | ISC | 中身のない空のパッケージ |

MIT ライセンスは、著作権表示とライセンス文を残せば商用利用・改変・再配布ができる（`node_modules/pptxgenjs/LICENSE` に原文）。
