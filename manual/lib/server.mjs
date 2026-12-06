// 録画する画面（手元の next start。本番・開発用の DB と外のサービスには一切つながない）の準備と起動。
// - ビルド：NEXT_PUBLIC_DEMO_MODE=false・NEXT_PUBLIC_MANUAL_RECORDING=1（メールを送らずにファイルへ残す録画用の取り込みが動く）
// - 起動：node --import lib/preload.mjs で next start の中に、組み込みの Postgres（サンプルデータ）と外のサービスの模擬を入れる
// - .env* の項目（本番・開発用の接続先・鍵）は、すべて空か模擬の値で上書きして渡す（ファイルより環境変数が優先される）
// - パスワード・受講リンクはサンプルデータを作るたびに乱数で作る（.work/run/secrets.json。章の後で消す。画面・ログに出さない）
import { spawn, execFileSync, execSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { pathToFileURL } from 'node:url'
import { MANUAL, ROOT, WORK } from './paths.mjs'

export const PORT = 3210
export const MOCK_PORT = 3211
export const BASE = `http://127.0.0.1:${PORT}`
const RUN = path.join(WORK, 'run')
const SEED_TAR = path.join(RUN, 'seed.tar')
const SECRETS = path.join(RUN, 'secrets.json')
const rand = () => randomBytes(24).toString('base64url')

/** .env* にある項目の名前（値は読まない・出さない）。すべて空で上書きするのに使う */
function envKeys() {
  const keys = new Set()
  for (const f of ['.env', '.env.local', '.env.development.local', '.env.production.local', '.env.production', '.env.development'])
    if (existsSync(path.join(ROOT, f))) for (const k of Object.keys(parseEnv(readFileSync(path.join(ROOT, f), 'utf8')))) keys.add(k)
  return keys
}

/** 録画用の環境変数（外のサービスは模擬だけ。鍵は録画のたびに作る乱数） */
function appEnv(extra = {}) {
  const blank = Object.fromEntries([...envKeys()].map((k) => [k, '']))
  const mock = `http://127.0.0.1:${MOCK_PORT}`
  return {
    ...process.env,
    ...blank,
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_DEMO_MODE: 'false',
    NEXT_PUBLIC_MANUAL_RECORDING: '1',
    BETTER_AUTH_SECRET: rand(),
    BETTER_AUTH_URL: BASE,
    APP_BASE_URL: BASE,
    CRON_SECRET: rand(),
    ANTHROPIC_API_KEY: 'manual-mock-key',
    ANTHROPIC_BASE_URL: mock,
    ANTHROPIC_MODEL: 'claude-opus-5-5',
    AI_USD_JPY: '160',
    R2_BUCKET: 'manual-bucket',
    R2_ENDPOINT: `${mock}/r2`,
    R2_ACCESS_KEY_ID: 'manual',
    R2_SECRET_ACCESS_KEY: rand(),
    RENDER_WORKER_URL: `${mock}/render`,
    RENDER_WORKER_SECRET: rand(),
    RENDER_CALLBACK_SECRET: rand(),
    MANUAL_MOCK_PORT: String(MOCK_PORT),
    ...extra,
  }
}

/** 録画用のビルド（.next。録画の後で npm run build をすれば通常のビルドに戻る） */
export function buildApp() {
  console.log('録画用のビルド（NEXT_PUBLIC_DEMO_MODE=false・NEXT_PUBLIC_MANUAL_RECORDING=1）')
  execSync('npx next build', { cwd: ROOT, stdio: 'inherit', env: appEnv() })
  writeMarker()
}
function writeMarker() {
  mkdirSync(WORK, { recursive: true })
  const id = readFileSync(path.join(ROOT, '.next', 'BUILD_ID'), 'utf8').trim()
  execSync(`node -e "require('fs').writeFileSync(process.argv[1], process.argv[2])" "${path.join(WORK, 'build-id.txt')}" "${id}"`)
}
/** .next が録画用のビルドか（ビルドの後に .next が作り直されていたら止める） */
function assertRecordingBuild() {
  const f = path.join(WORK, 'build-id.txt')
  const id = existsSync(path.join(ROOT, '.next', 'BUILD_ID')) ? readFileSync(path.join(ROOT, '.next', 'BUILD_ID'), 'utf8').trim() : null
  if (!id || !existsSync(f) || readFileSync(f, 'utf8').trim() !== id) throw new Error('録画用のビルドがありません（node run.mjs build）')
}

/** サンプルデータ（組み込みの Postgres の中身）を作る。パスワード・受講リンクも作り直す */
export function makeSeed() {
  rmSync(RUN, { recursive: true, force: true })
  mkdirSync(RUN, { recursive: true })
  execFileSync(
    process.execPath,
    [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), '--conditions=react-server', path.join(MANUAL, 'lib', 'seed.ts'), SEED_TAR, SECRETS, path.join(RUN, 'seed-mail.jsonl')],
    { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], env: appEnv({ APP_BASE_URL: BASE }) },
  )
}

let proc = null
let current = null

/** 章ごとに、サンプルデータの写しから起動する（章の中の変更は残らない）。戻り値の secrets は画面・ログに出さない */
export async function startServer(chapterId) {
  assertRecordingBuild()
  if (!existsSync(SEED_TAR)) makeSeed()
  for (const p of [PORT, MOCK_PORT])
    if (await fetch(`http://127.0.0.1:${p}/`).then(() => true, () => false)) throw new Error(`ポート ${p} が使われています（前の録画の残り？）`)
  const state = path.join(RUN, chapterId)
  rmSync(state, { recursive: true, force: true })
  mkdirSync(state, { recursive: true })
  const mailLog = path.join(state, 'mail.jsonl')
  const env = appEnv({ MANUAL_SEED_TAR: SEED_TAR, MANUAL_MAIL_LOG: mailLog })
  proc = spawn(
    process.execPath,
    ['--import', pathToFileURL(path.join(MANUAL, 'lib', 'preload.mjs')).href, path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-p', String(PORT), '-H', '127.0.0.1'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let log = ''
  const keep = (d) => {
    log += d
    if (log.length > 400_000) log = log.slice(-200_000)
  }
  proc.stdout.on('data', keep)
  proc.stderr.on('data', keep)
  current = { state, mailLog, getLog: () => log, renderSecret: env.RENDER_CALLBACK_SECRET }
  for (let i = 0; i < 240; i++) {
    if (proc.exitCode !== null) break
    const ok = await fetch(`${BASE}/`).then((r) => r.status === 200, () => false)
    if (ok) return { secrets: JSON.parse(readFileSync(SECRETS, 'utf8')), mailLog, serverLog: () => log }
    await new Promise((r) => setTimeout(r, 500))
  }
  console.error(log.slice(-3000))
  await stopServer()
  throw new Error('録画用のサーバーが起動しません')
}

/** 自分が起動したサーバー（とその子）だけを止め、章のデータ（メールの取り込み）を消す */
export async function stopServer() {
  if (proc) {
    try {
      execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {
      proc.kill()
    }
    proc = null
  }
  for (let i = 0; i < 40; i++) {
    const up = await fetch(`${BASE}/`).then(() => true, () => false)
    if (!up) break
    await new Promise((r) => setTimeout(r, 250))
  }
  if (current) rmSync(current.state, { recursive: true, force: true })
  current = null
}

/** すべての章が終わったら、サンプルデータ・パスワードのファイルを消す */
export function cleanupRun() {
  rmSync(RUN, { recursive: true, force: true })
}
