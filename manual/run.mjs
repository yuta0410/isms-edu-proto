// 情報セキュリティ教育ツールの操作マニュアル動画の作成。使い方（manual/ で）:
//   node run.mjs build            録画用のビルド（NEXT_PUBLIC_DEMO_MODE=false・録画用のメールの取り込みあり）を .next に作る
//   node run.mjs check [chNN]     台本の検査だけ（録画しない）
//   node run.mjs try chNN         台本の操作を早回しで通す（選択子の確認。動画は作らない）
//   node run.mjs chNN [chNN ...]  ナレーションを作り → 台本どおりに録画 → テロップ・章カード・ナレーション → out/chNN.mp4 → コンタクトシート
//   node run.mjs rerender chNN    録画し直さずに、保存したコマから書き出し直す（テロップの文言・位置だけ直したとき）
//   node run.mjs join             章の動画を 1 本（manual-full.mp4）につなぎ、目次（chapters.md）・再生ページ（index.html）・dist/ を出す
//   node run.mjs clean            サンプルデータ・パスワードのファイル（.work/run）を消す
// 章ごとに、サンプルデータの写し（組み込みの Postgres）と外のサービスの模擬で next start を起動し、章の後で止めて消す（＝元に戻す）。
// 録画と書き出しは1章ずつ（メモリが少ない PC のため）。録画の前に空きメモリを確かめる。
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { freemem } from 'node:os'
import path from 'node:path'
import { loadScript } from './lib/script.mjs'
import { OUT, SCRIPTS, WORK } from './lib/paths.mjs'
import { buildApp, cleanupRun, makeSeed, startServer, stopServer } from './lib/server.mjs'
import { record } from './lib/recorder.mjs'
import { renderChapter } from './lib/render.mjs'
import { contactSheets } from './lib/sheet.mjs'
import { joinAll } from './lib/join.mjs'
import { narrateChapter } from './lib/narration.mjs'

/** 録画を始めてよい空きメモリ（GB） */
const MIN_FREE_GB = 1.6

const [cmd, ...rest] = process.argv.slice(2)
mkdirSync(OUT, { recursive: true })
mkdirSync(WORK, { recursive: true })

const allIds = () =>
  readdirSync(SCRIPTS)
    .filter((f) => /^ch\d\d\.yaml$/.test(f))
    .map((f) => f.replace(/\.yaml$/, ''))
    .sort()

function checkMemory(id) {
  const gb = freemem() / 1024 ** 3
  console.log(`   空きメモリ ${gb.toFixed(2)} GB`)
  if (gb < MIN_FREE_GB) throw new Error(`空きメモリが少ないため ${id} の録画を始めません（${gb.toFixed(2)} GB・${MIN_FREE_GB} GB 以上が必要）`)
}

async function chapter(id, { rerender = false, fast = false } = {}) {
  const script = loadScript(id)
  const workDir = path.join(WORK, id)
  mkdirSync(workDir, { recursive: true })
  const narr = fast ? null : await narrateChapter(script)
  if (narr) console.log(`   ナレーション: 最初 ${narr.intro?.duration.toFixed(1)}秒・小見出し ${narr.sections.map((n) => n?.duration.toFixed(1)).join('／')}秒・ポイント ${narr.points?.duration.toFixed(1)}秒`)
  if (rerender) return finish(id, script, workDir, JSON.parse(readFileSync(path.join(workDir, 'rec.json'), 'utf8')), narr)
  checkMemory(id)
  console.log(`== ${id} ${script.title}: サンプルデータの写しで起動${fast ? '（早回しの確認）' : ''}`)
  const { secrets, mailLog } = await startServer(id)
  let rec
  try {
    rec = await record(script, { workDir, secrets, mailLog, narr, fast })
  } finally {
    // 章の後: サーバーを止め、章の中で書き換えたデータ（メールの取り込みを含む）を消す
    await stopServer()
  }
  if (fast) {
    console.log(`   早回しの確認 OK（${rec.log.steps.length} 手順）`)
    if (rec.log.page_errors.length) console.log('   画面のエラー:', rec.log.page_errors)
    if (rec.log.blocked.length) console.log('   止めた通信:', rec.log.blocked)
    return null
  }
  writeFileSync(path.join(workDir, 'rec.json'), JSON.stringify(rec))
  return finish(id, script, workDir, rec, narr)
}

async function finish(id, script, workDir, rec, narr) {
  console.log(`   録画 ${rec.end.toFixed(1)}秒・${rec.frames.length}コマ（コマ送り ${rec.log.stepped.length} 区間）`)
  if (rec.log.blocked.length) console.log('   止めた通信:', rec.log.blocked)
  if (rec.log.page_errors.length) console.log('   画面のエラー:', rec.log.page_errors)
  const outFile = path.join(OUT, `${id}.mp4`)
  const r = await renderChapter(script, rec, { workDir, outFile, narr })
  const external = Object.keys(rec.log.hosts).filter((h) => h !== '127.0.0.1' && h !== 'localhost')
  writeFileSync(path.join(workDir, 'log.json'), JSON.stringify({ ...rec.log, render: r, external_hosts: external }, null, 1))
  console.log(`   書き出し ${outFile}（${r.total_sec}秒、テロップ ${r.captions.length}、音量 ${r.loudness.lufs} LUFS・${r.loudness.true_peak} dBTP）`)
  if (external.length) console.log('   外部のホスト（GET のみ）:', external.join(', '))
  const short = r.captions.filter((c) => c.end - c.start < 2.5)
  if (short.length) console.log('   注意: 表示が 2.5 秒未満のテロップ:', short.map((c) => `${c.step}(${(c.end - c.start).toFixed(1)}s)`).join(' '))
  const sheets = await contactSheets(outFile, path.join(OUT, 'sheets', id), { every: 4, tmp: path.join(workDir, 'sheet_tmp') })
  console.log(`   コンタクトシート: ${sheets.join(' ')}`)
  return r
}

if (cmd === 'build') buildApp()
else if (cmd === 'seed') makeSeed()
else if (cmd === 'clean') cleanupRun(), console.log('.work/run を消しました')
else if (cmd === 'check') for (const id of rest.length ? rest : allIds()) loadScript(id), console.log(`OK ${id}`)
else if (cmd === 'join') {
  // 部の順（第1部・第2部・第3部）に並べ、部の中は章の番号順（第17章は第2部の最後＝第12章の後ろ、第3部の前）
  const partNo = (c) => Number(/^第(\d+)部/.exec(c.part)?.[1] ?? 99)
  const chapters = allIds()
    .map((id) => ({ id, ...loadScript(id) }))
    .sort((a, b) => partNo(a) - partNo(b) || a.id.localeCompare(b.id))
  const res = joinAll(chapters)
  console.log(`結合: ${res.full}（${res.total.toFixed(1)}秒・${res.toc.length} 章・小見出し ${res.sections} 個）・chapters.md・index.html・dist/`)
} else if (cmd === 'try') {
  for (const id of rest) await chapter(id, { fast: true })
} else if (cmd === 'rerender') {
  for (const id of rest) await chapter(id, { rerender: true })
} else if (cmd) {
  mkdirSync(path.join(OUT, 'sheets'), { recursive: true })
  const ids = cmd === 'all' ? allIds() : [cmd, ...rest]
  // 毎回、新しいサンプルデータ（パスワード・受講リンクも新しく）から始める
  makeSeed()
  for (const id of ids) await chapter(id)
  cleanupRun()
} else {
  console.log('使い方: node run.mjs build | seed | check [chNN] | try chNN | chNN... | all | rerender chNN | join | clean')
}
