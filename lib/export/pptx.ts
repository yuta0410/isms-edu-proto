/**
 * 教材を PPTX（PowerPoint）に書き出す（T14。対面研修用）。ブラウザで作ってそのままダウンロードする。
 * ライブラリ：pptxgenjs（MIT。docs/THIRD_PARTY_LICENSES.md）。画像は使わない（文字だけ）。
 * - 1枚目：表紙（教材名・会社名・版・状態）
 * - スライド：タイトル・要点・出典。講師ナレーションは「ノート」に入れる
 * - 最後：確認テスト（問題と選択肢）と、解答・解説
 */
import { deckPublicSources, PUBLIC_SOURCE_NOTE, sourceHeading, sourceLabel } from "@/lib/sources";
import type { SlideDeck } from "@/lib/types";

const NAVY = "1E3A5F";
const INK = "1F2937";
const MUTED = "6B7280";
const ACCENT = "2563EB";
const FONT = "Meiryo";

export async function downloadPptx(
  deck: SlideDeck,
  meta: { companyName: string | null; versionLabel: string; statusLabel: string | null; fileName: string },
): Promise<void> {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE"; // 13.33 x 7.5 インチ（16:9）
  pptx.title = deck.title ?? deck.keyword;

  // 表紙
  const cover = pptx.addSlide();
  cover.background = { color: NAVY };
  cover.addText("情報セキュリティ教育", { x: 0.8, y: 1.6, w: 11.7, h: 0.5, fontFace: FONT, fontSize: 18, color: "BFDBFE" });
  cover.addText(deck.title ?? deck.keyword, { x: 0.8, y: 2.2, w: 11.7, h: 1.4, fontFace: FONT, fontSize: 36, bold: true, color: "FFFFFF" });
  if (deck.description) {
    cover.addText(deck.description, { x: 0.8, y: 3.7, w: 11.7, h: 0.9, fontFace: FONT, fontSize: 16, color: "E5E7EB" });
  }
  cover.addText(
    [meta.companyName, meta.versionLabel, meta.statusLabel, deck.estimated_minutes ? `目安 ${deck.estimated_minutes} 分` : null].filter(Boolean).join("　｜　"),
    { x: 0.8, y: 6.3, w: 11.7, h: 0.5, fontFace: FONT, fontSize: 12, color: "BFDBFE" },
  );

  // 本文のスライド
  deck.slides.forEach((s, i) => {
    const sl = pptx.addSlide();
    sl.background = { color: "FFFFFF" };
    sl.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: NAVY } });
    sl.addText(s.title, { x: 0.7, y: 0.45, w: 11.9, h: 0.9, fontFace: FONT, fontSize: 28, bold: true, color: INK });
    const emphasis = s.emphasis ?? [];
    sl.addText(
      s.bullets.map((b, k) => ({
        text: s.layout === "flow" ? `${k + 1}．${b}` : b,
        options: {
          bullet: s.layout === "flow" ? false : { code: "25CF" },
          bold: emphasis.some((w) => b.includes(w)),
          color: emphasis.some((w) => b.includes(w)) ? ACCENT : INK,
          breakLine: true,
          paraSpaceAfter: 14,
        },
      })),
      { x: 0.9, y: 1.6, w: 11.5, h: 4.4, fontFace: FONT, fontSize: 22, valign: "top" },
    );
    const src = (s.sources ?? []).map(sourceLabel).join(" ／ ");
    if (src) sl.addText(`${sourceHeading(s.section)}：${src}`, { x: 0.7, y: 6.35, w: 11.0, h: 0.6, fontFace: FONT, fontSize: 10, color: MUTED, valign: "bottom" });
    sl.addText(`${i + 1} / ${deck.slides.length}`, { x: 11.8, y: 6.75, w: 1.2, h: 0.4, fontFace: FONT, fontSize: 10, color: MUTED, align: "right" });
    if (s.narration) sl.addNotes(s.narration);
  });

  // 出典の一覧（公開資料を挙げたときだけ）と注意書き
  const sources = deckPublicSources(deck.slides);
  if (sources.length > 0) {
    const sl = pptx.addSlide();
    sl.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: NAVY } });
    sl.addText("出典の一覧", { x: 0.7, y: 0.4, w: 11.9, h: 0.6, fontFace: FONT, fontSize: 24, bold: true, color: INK });
    sl.addText(
      sources.map((l) => ({ text: l, options: { bullet: { code: "25CF" }, breakLine: true, paraSpaceAfter: 8 } })),
      { x: 0.9, y: 1.2, w: 11.5, h: 4.4, fontFace: FONT, fontSize: 13, color: INK, valign: "top" },
    );
    sl.addText(PUBLIC_SOURCE_NOTE, { x: 0.7, y: 5.8, w: 11.9, h: 0.9, fontFace: FONT, fontSize: 11, color: MUTED, valign: "top" });
  }

  // 確認テスト（問題）
  deck.quiz.forEach((q, i) => {
    const sl = pptx.addSlide();
    sl.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: NAVY } });
    sl.addText(`確認テスト　問${i + 1}`, { x: 0.7, y: 0.4, w: 11.9, h: 0.5, fontFace: FONT, fontSize: 14, color: MUTED });
    sl.addText(q.question, { x: 0.7, y: 0.9, w: 11.9, h: 1.4, fontFace: FONT, fontSize: 22, bold: true, color: INK, valign: "top" });
    sl.addText(
      q.options.map((o, k) => ({ text: `${String.fromCharCode(65 + k)}．${o}`, options: { breakLine: true, paraSpaceAfter: 12 } })),
      { x: 0.9, y: 2.5, w: 11.5, h: 4.2, fontFace: FONT, fontSize: 20, color: INK, valign: "top" },
    );
  });

  // 解答・解説
  const ans = pptx.addSlide();
  ans.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: NAVY } });
  ans.addText("確認テスト　解答と解説", { x: 0.7, y: 0.4, w: 11.9, h: 0.7, fontFace: FONT, fontSize: 24, bold: true, color: INK });
  ans.addText(
    deck.quiz.map((q, i) => ({
      text: `問${i + 1}　正解 ${String.fromCharCode(65 + q.answer_index)}${q.explanation ? `：${q.explanation}` : ""}`,
      options: { breakLine: true, paraSpaceAfter: 8 },
    })),
    { x: 0.7, y: 1.3, w: 11.9, h: 5.8, fontFace: FONT, fontSize: 13, color: INK, valign: "top", fit: "shrink" },
  );

  await pptx.writeFile({ fileName: meta.fileName.endsWith(".pptx") ? meta.fileName : `${meta.fileName}.pptx` });
}
