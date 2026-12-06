/**
 * 証跡 PDF をサーバー側で作る（T15）。入力は発行時に凍結したスナップショットだけ。
 * 発行した PDF は R2（非公開）にそのまま保存し、再ダウンロードは保存したファイルを渡す（app/api/evidence）。
 * 作成日時は発行日時に固定しているので、同じスナップショットからは同じバイト列ができる（保存前に発行した証跡の移行に使う）。
 * ライブラリ：pdfkit・qrcode（MIT）。pdf-lib は日本語フォントの切り出しで文字が欠けたため使わない。
 * フォント：BIZ UDゴシック（SIL OFL 1.1、assets/fonts）。使った文字だけを PDF に埋め込む。
 */
import "server-only";

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import PDFDocument from "pdfkit";
import QRCode from "qrcode";

import type { EvidenceSnapshot } from "@/lib/evidence-types";
import { SERVICE_NAME } from "@/lib/brand";

const W = 595.28;
const H = 841.89;
const M = 40;
const INK = "#1f2937";
const MUTED = "#6b7280";
const LINE = "#cfd3da";
const HEAD_BG = "#eff1f5";
const NAVY = "#1e3a5f";

let fontCache: Promise<{ regular: Buffer; bold: Buffer }> | null = null;
function loadFonts() {
  fontCache ??= (async () => {
    const dir = join(process.cwd(), "assets", "fonts");
    const [regular, bold] = await Promise.all([readFile(join(dir, "BIZUDGothic-Regular.ttf")), readFile(join(dir, "BIZUDGothic-Bold.ttf"))]);
    return { regular, bold };
  })().catch((e) => {
    fontCache = null;
    throw e;
  });
  return fontCache;
}

/** PDF をダウンロードさせる応答（ファイル名は文書番号） */
export function pdfResponse(bytes: Uint8Array, reportNo: string, sha: string): Response {
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${reportNo}.pdf"; filename*=UTF-8''${encodeURIComponent(`証跡_${reportNo}.pdf`)}`,
      "Cache-Control": "no-store",
      "X-Evidence-Sha256": sha,
    },
  });
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

interface Col {
  label: string;
  width: number;
  align?: "left" | "right" | "center";
}

/** pdfkit の上に、改ページつきの段落・表を書く小さな道具（y は上から下へ増える） */
class Writer {
  y = M;
  constructor(
    readonly doc: PDFKit.PDFDocument,
    private reportNo: string,
  ) {}

  newPage() {
    this.doc.addPage({ size: "A4", margin: 0 });
    this.y = M;
    this.text(`${this.reportNo}（続き）`, M, this.y, 8, { color: MUTED });
    this.y += 18;
  }

  /** 残りの高さが足りなければ改ページする。改ページしたら true */
  ensure(h: number): boolean {
    if (this.y + h > H - M - 28) {
      this.newPage();
      return true;
    }
    return false;
  }

  text(s: string, x: number, y: number, size: number, o: { bold?: boolean; color?: string } = {}) {
    this.doc.font(o.bold ? "b" : "r").fontSize(size).fillColor(o.color ?? INK).text(s, x, y, { lineBreak: false });
  }

  width(s: string, size: number, bold = false) {
    return this.doc.font(bold ? "b" : "r").fontSize(size).widthOfString(s);
  }

  /** 文字単位で折り返す（日本語は語の区切りがないため） */
  wrap(s: string, maxW: number, size: number, bold = false): string[] {
    const out: string[] = [];
    for (const para of s.split(String.fromCharCode(10))) {
      let line = "";
      for (const ch of [...para]) {
        if (line && this.width(line + ch, size, bold) > maxW) {
          out.push(line);
          line = ch;
        } else line += ch;
      }
      out.push(line);
    }
    return out;
  }

  rect(x: number, y: number, w: number, h: number, o: { fill?: string; stroke?: string }) {
    this.doc.save();
    this.doc.rect(x, y, w, h).lineWidth(0.5);
    if (o.fill && o.stroke) this.doc.fillAndStroke(o.fill, o.stroke);
    else if (o.fill) this.doc.fill(o.fill);
    else if (o.stroke) this.doc.stroke(o.stroke);
    this.doc.restore();
  }

  paragraph(s: string, size = 9, o: { color?: string } = {}) {
    for (const line of this.wrap(s, W - M * 2, size)) {
      this.ensure(size + 4);
      this.text(line, M, this.y, size, { color: o.color });
      this.y += size + 4;
    }
  }

  heading(s: string) {
    this.ensure(40);
    this.y += 10;
    this.rect(M, this.y, 3, 14, { fill: NAVY });
    this.text(s, M + 8, this.y + 1, 11.5, { bold: true });
    this.y += 22;
  }

  table(cols: Col[], rows: string[][], size = 8) {
    const pad = 3;
    const lineH = size + 3;
    const heads = cols.map((c) => this.wrap(c.label, c.width - pad * 2, size, true));
    const drawHeader = () => {
      const h = Math.max(...heads.map((l) => l.length)) * lineH + pad * 2;
      let x = M;
      cols.forEach((c, i) => {
        this.rect(x, this.y, c.width, h, { fill: HEAD_BG, stroke: LINE });
        heads[i].forEach((line, k) => this.text(line, x + pad, this.y + pad + k * lineH, size, { bold: true }));
        x += c.width;
      });
      this.y += h;
    };
    this.ensure(lineH * 3);
    drawHeader();
    for (const r of rows) {
      const cells = r.map((v, i) => this.wrap(v, cols[i].width - pad * 2, size));
      const h = Math.max(...cells.map((c) => c.length)) * lineH + pad * 2;
      if (this.ensure(h)) drawHeader();
      let x = M;
      cells.forEach((lines, i) => {
        const c = cols[i];
        this.rect(x, this.y, c.width, h, { stroke: LINE });
        lines.forEach((line, k) => {
          const w = this.width(line, size);
          const tx = c.align === "right" ? x + c.width - pad - w : c.align === "center" ? x + (c.width - w) / 2 : x + pad;
          this.text(line, tx, this.y + pad + k * lineH, size);
        });
        x += c.width;
      });
      this.y += h;
    }
    this.y += 6;
  }
}

/** 列幅の割合を本文の幅に合わせる */
function cols(spec: [string, number, Col["align"]?][]): Col[] {
  const total = spec.reduce((a, s) => a + s[1], 0);
  return spec.map(([label, w, align]) => ({ label, width: ((W - M * 2) * w) / total, align }));
}

function drawQr(doc: PDFKit.PDFDocument, text: string, x: number, y: number, size: number) {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const q = 2; // 余白（モジュール数）
  const cell = size / (n + q * 2);
  doc.save();
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.modules.get(r, c)) {
        c++;
        continue;
      }
      let e = c;
      while (e < n && qr.modules.get(r, e)) e++;
      doc.rect(x + (q + c) * cell, y + (q + r) * cell, (e - c) * cell, cell);
      c = e;
    }
  }
  doc.fill("#000000");
  doc.restore();
}

const STATUS: Record<EvidenceSnapshot["learners"][number]["status"], string> = { completed: "修了", in_progress: "受講中", not_started: "未受講" };

export async function renderEvidencePdf(s: EvidenceSnapshot): Promise<Uint8Array> {
  const fonts = await loadFonts();
  const issued = new Date(s.issued_at);
  const doc = new PDFDocument({
    size: "A4",
    margin: 0,
    bufferPages: true,
    compress: true,
    // 作成日時を発行日時に固定する（同じスナップショットから同じ PDF を作るため）
    info: { Title: `${s.title}（${s.report_no}）`, Author: s.company, Creator: SERVICE_NAME, Producer: SERVICE_NAME, CreationDate: issued, ModDate: issued },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res, rej) => {
    doc.on("end", () => res(Buffer.concat(chunks)));
    doc.on("error", rej);
  });
  doc.registerFont("r", fonts.regular);
  doc.registerFont("b", fonts.bold);

  const w = new Writer(doc, s.report_no);
  const issuedLabel = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "long", timeStyle: "short" }).format(issued);

  // 表紙の見出し
  w.text(SERVICE_NAME, M, w.y, 9, { color: MUTED });
  w.text(`文書番号：${s.report_no}`, W - M - 100 - w.width(`文書番号：${s.report_no}`, 9), w.y, 9, { color: MUTED });
  w.y += 26;
  w.text(s.title, M, w.y, 18, { bold: true });
  w.y += 28;
  w.rect(M, w.y, W - M * 2 - 100, 1.5, { fill: NAVY });
  drawQr(doc, s.verify_url, W - M - 90, M, 90);
  w.text("検証用 QR コード", W - M - 78, M + 92, 7, { color: MUTED });
  w.y += 12;
  const meta: [string, string][] = [
    ["対象企業", s.company],
    ["対象期間", s.period_label],
    ["絞り込み", `${s.filter_labels.course}／${s.filter_labels.group}`],
    ["発行日時", issuedLabel],
    ["発行者", s.issued_by],
    ["合格基準", `正答率 ${s.pass_rate}% 以上`],
  ];
  for (const [k, v] of meta) {
    w.text(k, M, w.y, 9.5, { color: MUTED });
    const lines = w.wrap(v, W - M * 2 - 170, 9.5);
    lines.forEach((line, i) => w.text(line, M + 70, w.y + i * 13, 9.5));
    w.y += 13 * lines.length + 3;
  }

  // 1. 実施の概要
  w.heading("1. 実施の概要");
  const sm = s.summary;
  const rate = sm.targets > 0 ? Math.round((sm.completed / sm.targets) * 1000) / 10 : 0;
  const stats: [string, string][] = [
    ["対象者数", `${sm.targets} 名`],
    ["修了者数", `${sm.completed} 名（${rate}%）`],
    ["合格者数", `${sm.passed} 名`],
    ["修了者の平均点", sm.avg_score === null ? "—" : `${sm.avg_score} 点`],
    ["平均学習時間", sm.avg_study_minutes === null ? "—" : `${sm.avg_study_minutes} 分`],
  ];
  w.ensure(46);
  const boxW = (W - M * 2) / stats.length;
  stats.forEach(([k, v], i) => {
    const x = M + i * boxW;
    w.rect(x, w.y, boxW, 40, { stroke: LINE });
    w.text(k, x + 6, w.y + 6, 8, { color: MUTED });
    w.text(v, x + 6, w.y + 20, 11.5, { bold: true });
  });
  w.y += 48;
  w.paragraph("修了：教材のスライドを最後まで閲覧し、確認テストを終えたもの（合否は合格基準による）。学習時間はスライドの閲覧時間の合計（受講画面の記録）。", 8, { color: MUTED });

  // 2. 配信と通知の履歴
  w.heading("2. 配信と通知の履歴");
  w.table(
    cols([["配信日", 12], ["教材（版）", 26], ["対象グループ", 14], ["期限", 11], ["修了／対象", 10, "right"], ["案内メール", 9, "right"], ["リマインド（自動・手動）", 20]]),
    s.deliveries.map((d) => [
      d.distributed_at.slice(0, 10),
      `${d.course_title}（第${d.version_no}版）`,
      d.groups,
      d.due_on,
      `${d.completed}／${d.targets}`,
      `${d.mails.delivery}通`,
      `${d.mails.auto_reminder}通・${d.mails.manual_reminder}通${d.last_reminded_at ? `（最終 ${d.last_reminded_at.slice(0, 10)}）` : ""}${d.mails.failed > 0 ? `　送信失敗 ${d.mails.failed}通` : ""}`,
    ]),
  );

  // 3. 使用教材と改訂履歴
  w.heading("3. 使用教材と改訂履歴");
  for (const c of s.courses) {
    w.ensure(30);
    for (const line of w.wrap(`${c.title}（${c.scope_label}）　この期間に配信した版：${c.used_versions.map((n) => `第${n}版`).join("・")}`, W - M * 2, 9, true)) {
      w.text(line, M, w.y, 9, { bold: true });
      w.y += 13;
    }
    w.y += 2;
    w.table(
      cols([["版", 5, "center"], ["状態", 12], ["承認・提供日時", 15], ["監修", 7], ["自社の承認", 19], ["変更内容", 20], ["内容のハッシュ値（SHA-256・先頭16桁）", 22]]),
      c.versions.map((v) => [
        `${v.no}`,
        v.status,
        v.approved_at ?? "—",
        v.supervision,
        v.company_approval === undefined ? "—" : v.company_approval ? `${v.company_approval.approved_at} ${v.company_approval.approved_by}` : "未承認",
        v.change_note,
        v.content_sha256 ? v.content_sha256.slice(0, 16) : "—",
      ]),
    );
  }
  w.paragraph("承認した版の内容は変更できず、改訂は新しい版として記録される。受講記録は受講した版に紐づいたまま残る。標準教材の「承認・提供日時」は運営が各社に提供した日時、「自社の承認」は自社の管理者が承認した日時と承認者（追記のみの記録）。", 8, { color: MUTED });

  // 4. 受講者明細
  w.heading("4. 受講者明細");
  w.table(
    cols([["氏名", 13], ["部署", 11], ["教材（版）", 29], ["状態", 7, "center"], ["修了日時", 15], ["得点", 6, "right"], ["合否", 7, "center"], ["回数", 5, "right"], ["学習", 6, "right"]]),
    s.learners.map((l) => [
      l.name,
      l.department || "—",
      `${l.course_title}（第${l.version_no}版）`,
      STATUS[l.status],
      l.completed_at ?? "—",
      l.score === null ? "—" : `${l.score}`,
      l.passed === null ? "—" : l.passed ? "合格" : "不合格",
      `${l.attempts}`,
      `${l.study_minutes}分`,
    ]),
    7.5,
  );

  // 5. 本書の検証
  w.heading("5. 本書の検証について");
  w.paragraph(
    "本書は発行時点の受講記録から作成し、発行時に本ファイルのハッシュ値（SHA-256）を記録している。下記の検証ページ（または1ページ目の QR コード）を開き、本ファイルを選ぶと、記録したハッシュ値と照合できる（ファイルは送信されず、ブラウザの中で計算する）。1文字でも改変されていれば一致しない。",
    8.5,
  );
  w.paragraph(`検証ページ：${s.verify_url}`, 8.5);

  // 全ページの下端に会社名・文書番号とページ番号
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc.save().moveTo(M, H - M - 14).lineTo(W - M, H - M - 14).lineWidth(0.5).stroke(LINE).restore();
    w.text(`${s.company}　${s.report_no}`, M, H - M - 8, 7.5, { color: MUTED });
    const label = `${i + 1} / ${range.count}`;
    w.text(label, W - M - w.width(label, 7.5), H - M - 8, 7.5, { color: MUTED });
  }
  doc.end();
  return new Uint8Array(await done);
}
