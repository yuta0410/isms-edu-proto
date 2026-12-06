// 録画で使う架空のファイル（社内規定のサンプル PDF・受講者の CSV）を manual/assets に作る。実在の会社・個人の情報は入れない
// node manual/lib/make-assets.cjs（プロジェクトのルートで）
const fs = require('node:fs')
const path = require('node:path')
const PDFDocument = require('pdfkit')
const out = path.join(__dirname, '..', 'assets')
fs.mkdirSync(out, { recursive: true })
const font = path.join(process.cwd(), 'assets', 'fonts', 'BIZUDGothic-Regular.ttf')
const pdf = path.join(out, 'sample-telework-policy.pdf')
if (!fs.existsSync(pdf)) {
  const doc = new PDFDocument({ size: 'A4', margin: 60, info: { Title: 'テレワーク規程（サンプル）' } })
  doc.pipe(fs.createWriteStream(pdf))
  doc.font(font)
  doc.fontSize(18).text('テレワーク規程（サンプル）', { align: 'center' }).moveDown(0.5)
  doc.fontSize(10).text('※ 操作マニュアルの録画用に作った架空の規程です', { align: 'center' }).moveDown(1.5)
  const arts = [
    ['第1条（目的）', 'この規程は、社外で業務を行うときの情報の取り扱いを定める。'],
    ['第3条（使用する機器）', '社外で業務を行うときは、会社が貸与したパソコンのみを使用する。'],
    ['第4条（作業場所）', '公共の場所で業務を行うときは、画面をのぞき見されない場所を選ぶ。'],
    ['第5条（接続）', '社外から業務システムに接続するときは、多要素認証を使用する。'],
    ['第6条（持ち出し）', 'USBメモリ等で業務データを持ち出すときは、事前に上長の許可を得る。'],
  ]
  for (const [h, b] of arts) doc.fontSize(13).text(h).fontSize(11).text(b).moveDown(0.8)
  doc.end()
}
const csv = path.join(out, 'sample-members.csv')
if (!fs.existsSync(csv))
  fs.writeFileSync(csv, '氏名,メールアドレス,部署,グループ\n森 一樹,mori@example.test,製造部,\n清水 葵,shimizu@example.test,営業部,営業部\n林 拓海,hayashi@example.test,総務部,\n', 'utf8')
console.log(fs.readdirSync(out))
