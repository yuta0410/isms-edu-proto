// 録画用の起動で、next start の中に先に読み込む（node --import）。
// 1. 組み込みの Postgres（PGlite）を、サンプルデータのファイル（lib/seed.ts が作った tar）の写しから起動し、
//    アプリの DB（globalThis.__ismsDb。lib/db/index.ts が使う）にする。接続のロールは本番と同じ app_user（RLS が効く）
// 2. 外のサービスの模擬（http://127.0.0.1:MANUAL_MOCK_PORT。本物の Claude API・R2・動画の書き出しにはつながない）
//    - /v1/messages：Claude API（保存しておいた生成結果を、短い時間で少しずつ返す）
//    - /r2/<bucket>/<key>：R2（置いたファイルはメモリに。動画は手元の見本の MP4 を返す。途中から読む指定に応える）
//    - /render/render：動画の書き出し（受け付け → 数秒後に、教材名を出した数秒の見本の MP4 を手元の ffmpeg で作って置き、
//      署名つきで完了を知らせる。作れないときは研修動画の見本を置く）
// メール（Resend）はアプリの録画用の取り込み（MANUAL_MAIL_LOG）で、送らずにファイルへ
import { createHash, createHmac } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'

const ROOT = process.cwd()
const env = process.env
if (env.NEXT_PUBLIC_MANUAL_RECORDING !== '1' || !env.MANUAL_SEED_TAR || !env.MANUAL_MOCK_PORT) {
  throw new Error('録画用の起動（manual/lib/server.mjs）の外では使えません')
}

// ------------------------------------------------------------------ DB
const pg = new PGlite({ loadDataDir: new Blob([readFileSync(env.MANUAL_SEED_TAR)]) })
await pg.waitReady
await pg.exec('set role app_user')
// PGlite は1つの接続。同時に来た処理（画面の読み込みとログインなど）が混ざらないよう、1つずつ順番に通す
let chain = Promise.resolve()
const exclusive = (fn) => {
  const run = chain.then(fn, fn)
  chain = run.catch(() => undefined)
  return run
}
const client = new Proxy(pg, {
  get(t, k) {
    if (k === 'query' || k === 'exec' || k === 'transaction') return (...a) => exclusive(() => t[k](...a))
    const v = Reflect.get(t, k)
    return typeof v === 'function' ? v.bind(t) : v
  },
})
const db = drizzle(client)
// node-postgres と同じく execute の結果に rowCount を付ける（アプリが件数を見る）
const withRowCount = (tx) =>
  new Proxy(tx, {
    get(t, k) {
      if (k === 'execute')
        return async (q) => {
          const r = await t.execute(q)
          return { ...r, rowCount: r.affectedRows ?? r.rows.length }
        }
      return Reflect.get(t, k)
    },
  })
globalThis.__ismsDb = new Proxy(db, {
  get(t, k) {
    if (k === 'transaction') return (fn, cfg) => t.transaction((tx) => fn(withRowCount(tx)), cfg)
    if (k === 'execute') return withRowCount(t).execute
    return Reflect.get(t, k)
  },
})
const role = (await pg.query('select current_user as r')).rows[0].r
if (role !== 'app_user') throw new Error(`接続のロールが app_user ではありません: ${role}`)
console.log('[manual] 組み込みの Postgres（サンプルデータ）を app_user で使います')

// ------------------------------------------------------------------ 模擬：Claude API
const STD = (f) => JSON.parse(readFileSync(path.join(ROOT, 'standard-review', f), 'utf8'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const lastText = (body) => {
  const c = body.messages?.at(-1)?.content
  return typeof c === 'string' ? c : (c ?? []).filter((x) => x.type === 'text').map((x) => x.text).join('\n')
}
/** <company_policy> の P1：［カテゴリ］規定値（規定名 条） を読む */
const policyRefs = (prompt) =>
  [...prompt.matchAll(/^P(\d+)：［([^］]+)］(.+?)（(.+?)）$/gm)].map((m) => ({ ref: `P${m[1]}`, category: m[2], value: m[3], source: m[4] }))
/** テーマに関係するルール（カテゴリ名がテーマの語に合うもの。なければ最初の2つ） */
function relevant(rules, theme) {
  const words = [
    [/メール|標的型|フィッシング/, /メール|フィッシング/],
    [/パスワード|認証/, /パスワード|認証/],
    [/テレワーク|持ち出し|社外/, /テレワーク|社外|認証|持ち出し/],
    [/インシデント|報告|事故/, /インシデント|報告/],
  ]
  for (const [t, c] of words) if (t.test(theme)) {
    const hit = rules.filter((r) => c.test(r.category) || c.test(r.value))
    if (hit.length) return hit.slice(0, 3)
  }
  return rules.slice(0, 2)
}
const toRawSlide = (s) => ({
  section: s.section,
  layout: s.layout ?? 'bullets',
  title: s.title,
  bullets: s.bullets,
  emphasis: s.emphasis ?? [],
  narration: s.narration,
  // 名前を変えた資料の古い key は今の key に（lib/sources.ts の RENAMED_KEYS と同じ）
  public_sources: (s.sources ?? []).filter((x) => x.kind === 'public').map((x) => ({ ipa_5rules: 'ipa_6rules' })[x.key] ?? x.key),
  from_instruction: false,
  policy_rules: [],
})
const toRawQuiz = (q) => ({
  category: q.category,
  question: q.question,
  options: q.options,
  answer_index: q.answer_index,
  explanation: q.explanation,
  option_explanations: q.option_explanations,
})
function companySlide(rules) {
  return {
    section: 'company_rule',
    layout: 'bullets',
    title: '当社のルール（社内規定より）',
    bullets: rules.map((r) => r.value.slice(0, 40)),
    emphasis: [],
    narration:
      'ここからは当社のルールです。社内規定では、' +
      rules.map((r) => `${r.value}こと`).join('、また、') +
      'と定めています。一般的な対策に加えて、この会社のルールとして必ず守ってください。わからないときは、自己判断せずに情報システム担当に相談しましょう。',
    public_sources: [],
    from_instruction: false,
    policy_rules: rules.map((r) => r.ref),
  }
}
function companyQuiz(rules) {
  const r = rules[0]
  return {
    category: 'telework',
    question: '当社の社内規定に沿った行動はどれですか？',
    options: [r.value.slice(0, 40), '自分の判断で、やりやすい方法に変える', '忙しいときは、後で確認すればよい', '周りの人と同じにしていれば問題ない'],
    answer_index: 0,
    explanation: `社内規定（${r.source}）で「${r.value}」と定めています。`,
    option_explanations: ['社内規定のとおりで、正しい行動です。', '自己判断でルールを変えてはいけません。', '後回しにすると事故につながります。', '周りに合わせるのではなく、規定を確かめましょう。'],
  }
}
/** 要求に合わせて、保存しておいた生成結果（標準教材の見本から作る）を返す */
function aiAnswer(body) {
  const prompt = lastText(body)
  const schema = body.output_config?.format?.schema
  const req = schema?.required ?? []
  if (req.includes('is_policy')) {
    return {
      is_policy: true,
      title: 'テレワーク規程（サンプル）',
      rules: [
        { category: 'telework', value: '社外で業務をするときは会社が貸与したパソコンだけを使う', article_ref: '第3条', source_excerpt: '社外で業務を行うときは、会社が貸与したパソコンのみを使用する。' },
        { category: 'telework', value: 'カフェなど公共の場所では、画面をのぞき見されない席で作業する', article_ref: '第4条', source_excerpt: '公共の場所で業務を行うときは、画面をのぞき見されない場所を選ぶ。' },
        { category: 'password', value: '社外から接続するときは多要素認証を使う', article_ref: '第5条', source_excerpt: '社外から業務システムに接続するときは、多要素認証を使用する。' },
        { category: 'removable_media', value: 'USBメモリで業務データを持ち出すときは上長の許可を得る', article_ref: '第6条', source_excerpt: 'USBメモリ等で業務データを持ち出すときは、事前に上長の許可を得る。' },
      ],
    }
  }
  if (!schema && /本文を、そのままテキストに書き起こして/.test(prompt)) {
    return 'テレワーク規程（サンプル）\n第1条（目的）この規程は、社外で業務を行うときの情報の取り扱いを定める。\n第3条（使用する機器）社外で業務を行うときは、会社が貸与したパソコンのみを使用する。\n第4条（作業場所）公共の場所で業務を行うときは、画面をのぞき見されない場所を選ぶ。\n第5条（接続）社外から業務システムに接続するときは、多要素認証を使用する。\n第6条（持ち出し）USBメモリ等で業務データを持ち出すときは、事前に上長の許可を得る。'
  }
  if (req.includes('sender_name')) {
    // 標的型メール訓練の文面（架空の差出人。実在の企業名・URL は使わない）
    return {
      sender_name: '総務部 経費精算担当',
      subject: '【本日締め切り】経費精算の差し戻しについて',
      body: [
        'お疲れさまです。総務部 経費精算担当です。',
        '',
        '先月分の経費精算に不備があり、差し戻しとなっています。',
        '本日17時までに、下記から内容を確認して再申請してください。',
        '',
        '{{訓練リンク}}',
        '',
        '期限を過ぎると、今月の支払いに間に合わなくなります。',
        '',
        '総務部 経費精算担当',
      ].join('\n'),
      hints: ['「本日締め切り」と期限で急がせている', 'いつもの経費精算の手順と違う、メールのリンクから再申請させようとしている', '差し戻しの理由や申請番号など、具体的な内容が書かれていない'],
    }
  }
  const rules = policyRefs(prompt)
  if (req.includes('slides') && !req.includes('title')) {
    // 自社規定の差し込み（自社のルールのスライドと追加の問題だけ）
    const theme = /標準教材「(.+?)」/.exec(prompt)?.[1] ?? ''
    const use = relevant(rules, theme)
    if (!use.length) throw new Error('模擬：社内規定のルールが渡されていません')
    return { slides: [companySlide(use)], quiz: [companyQuiz(use)] }
  }
  if (req.includes('slides')) {
    const deck = STD('telework.json')
    const standard = /全社共通の標準教材です/.test(prompt)
    let slides = deck.slides.map(toRawSlide)
    if (!standard) {
      // 会社の教材：一般ルールは4枚まで。社内規定があれば「自社のルール」を1枚（まとめの前）
      const rule = slides.filter((s) => s.section === 'rule').slice(0, 4)
      const company = rules.length ? [companySlide(relevant(rules, 'テレワーク'))] : []
      slides = [...slides.filter((s) => s.section !== 'rule' && s.section !== 'summary'), ...rule, ...company, ...slides.filter((s) => s.section === 'summary')]
    }
    const spare = STD('personal-info.json').quiz.slice(0, 3).map(toRawQuiz)
    return { title: deck.title, description: deck.description, estimated_minutes: deck.estimated_minutes, slides, quiz: deck.quiz.map(toRawQuiz), spare_quiz: spare }
  }
  throw new Error('模擬：知らない依頼です')
}
async function anthropic(req, res, raw) {
  const body = JSON.parse(raw)
  let out
  try {
    out = aiAnswer(body)
  } catch (e) {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: String(e.message) } }))
    console.log(`[manual] 模擬の Claude API: ${e.message}`)
    return
  }
  const text = typeof out === 'string' ? out : JSON.stringify(out)
  const model = body.model ?? 'claude-opus-5-5'
  const usage = { input_tokens: 9000 + (raw.length % 3000), output_tokens: Math.round(text.length / 2), cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const msg = { id: `msg_manual_${Date.now()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } }
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ...msg, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  ev('message_start', { message: msg })
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  // 少しずつ返す（画面の「書いています」の表示が進む）。全体で約 6 秒
  const parts = 40
  const size = Math.ceil(text.length / parts)
  for (let i = 0; i < text.length; i += size) {
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: text.slice(i, i + size) } })
    await sleep(150)
  }
  ev('content_block_stop', { index: 0 })
  ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage })
  ev('message_stop', {})
  res.end()
}

// ------------------------------------------------------------------ 模擬：R2・動画の書き出し
const SAMPLE_MP4 = path.join(ROOT, 'video', 'out', 'password-mfa--d.mp4')
const SAMPLE_CHAPTERS = JSON.parse(readFileSync(path.join(ROOT, 'video', 'out', 'password-mfa--d.chapters.json'), 'utf8'))
const store = new Map()
const objectOf = (key) => store.get(key) ?? (key.endsWith('.mp4') && key.startsWith('videos/') ? { body: readFileSync(SAMPLE_MP4), type: 'video/mp4', meta: {} } : null)
function r2(req, res, raw, key) {
  if (req.method === 'PUT') {
    if (req.headers['if-none-match'] === '*' && store.has(key)) return res.writeHead(412).end()
    const meta = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k.startsWith('x-amz-meta-')).map(([k, v]) => [k.slice(11), v]))
    store.set(key, { body: raw, type: req.headers['content-type'] ?? 'application/octet-stream', meta })
    return res.writeHead(200, { etag: '"manual"' }).end()
  }
  if (req.method === 'DELETE') return store.delete(key), res.writeHead(204).end()
  const o = objectOf(key)
  if (!o) return res.writeHead(404).end()
  const metaH = Object.fromEntries(Object.entries(o.meta).map(([k, v]) => [`x-amz-meta-${k}`, v]))
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '')
  const n = o.body.length
  if (range) {
    const a = range[1] ? Number(range[1]) : 0
    const b = range[2] ? Math.min(Number(range[2]), n - 1) : n - 1
    res.writeHead(206, { 'content-type': o.type, 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${n}`, 'accept-ranges': 'bytes', ...metaH })
    return req.method === 'HEAD' ? res.end() : res.end(o.body.subarray(a, b + 1))
  }
  res.writeHead(200, { 'content-type': o.type, 'content-length': n, 'accept-ranges': 'bytes', ...metaH })
  return req.method === 'HEAD' ? res.end() : res.end(o.body)
}
// 書き出しの見本：教材名と「録画用の見本」を出した数秒の MP4（研修動画の見本は最初の画面が白く、別の教材名のため）。
// 1920×1080・H.264・無音の AAC。文字は textfile で渡す（教材名の記号をエスケープしない）。作業ファイルは .work/run に置いてすぐ消す
const CLIP_SECONDS = 8
const RUN_DIR = 'manual/.work/run'
function sampleClip(job) {
  mkdirSync(RUN_DIR, { recursive: true })
  const id = String(job.jobId ?? Date.now()).replace(/[^\w-]/g, '')
  const title = path.posix.join(RUN_DIR, `clip-${id}-title.txt`)
  const sub = path.posix.join(RUN_DIR, `clip-${id}-sub.txt`)
  const out = path.posix.join(RUN_DIR, `clip-${id}.mp4`)
  writeFileSync(title, String(job.lesson?.title ?? '教材').slice(0, 30))
  writeFileSync(sub, '録画用の見本の動画です（書き出した動画は、ここで再生できます）')
  const font = 'assets/fonts/BIZUDGothic-Bold.ttf'
  const vf = [
    `drawtext=fontfile=${font}:textfile=${title}:expansion=none:fontcolor=white:fontsize=84:x=(w-text_w)/2:y=(h-text_h)/2-60`,
    `drawtext=fontfile=${font}:textfile=${sub}:expansion=none:fontcolor=0xF4A04A:fontsize=40:x=(w-text_w)/2:y=(h/2)+70`,
    `drawbox=x=0:y=ih-12:w=iw*t/${CLIP_SECONDS}:h=12:color=0xF4A04A:t=fill`,
  ].join(',')
  const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x1E3A5F:s=1920x1080:r=30:d=${CLIP_SECONDS}`,
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', String(CLIP_SECONDS), '-vf', vf,
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-threads', '2', '-c:a', 'aac', '-b:a', '64k',
    '-movflags', '+faststart', out]
  return new Promise((resolve, reject) =>
    execFile('ffmpeg', args, { windowsHide: true }, (err, _o, stderr) => {
      try {
        if (err) return reject(new Error(String(stderr || err.message).slice(0, 200)))
        resolve(readFileSync(out))
      } finally {
        for (const f of [title, sub, out]) rmSync(f, { force: true })
      }
    }),
  )
}
async function render(req, res, raw) {
  if (req.headers.authorization !== `Bearer ${env.RENDER_WORKER_SECRET}`) return res.writeHead(401).end()
  const job = JSON.parse(raw)
  res.writeHead(202).end()
  console.log(`[manual] 模擬の書き出し：受け付け（${job.lesson?.title ?? ''}）`)
  // 書き出し中 → 完了（見本の MP4 を置いて、署名つきで知らせる）
  const clip = sampleClip(job).catch((e) => (console.log(`[manual] 見本の動画を作れなかったため研修動画の見本を使う（${e.message}）`), null))
  setTimeout(async () => {
    const made = await clip
    const body = made ?? readFileSync(SAMPLE_MP4)
    const total = made ? CLIP_SECONDS : SAMPLE_CHAPTERS.total_seconds
    store.set(job.output.key, { body, type: 'video/mp4', meta: { sha256: createHash('sha256').update(body).digest('hex') } })
    const chapters = (job.lesson?.chapters ?? []).map((c, i, a) => {
      const len = total / a.length
      return { index: c.index, title: c.title, start: Math.round(i * len * 1000) / 1000, end: Math.round((i + 1) * len * 1000) / 1000 }
    })
    const payload = JSON.stringify({ jobId: job.jobId, status: 'succeeded', durationSec: total, sizeBytes: body.length, renderSeconds: 342, chapters, error: null })
    const sig = createHmac('sha256', env.RENDER_CALLBACK_SECRET).update(payload).digest('hex')
    const r = await fetch(job.callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'x-render-signature': `sha256=${sig}` }, body: payload }).catch((e) => ({ status: String(e) }))
    console.log(`[manual] 模擬の書き出し：完了を知らせた（${r.status}）`)
  }, Number(env.MANUAL_RENDER_SECONDS ?? 12) * 1000)
}

const server = createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(chunks)
    const url = new URL(req.url, 'http://127.0.0.1')
    const p = url.pathname
    Promise.resolve()
      .then(() => {
        if (p.startsWith('/v1/messages')) return anthropic(req, res, raw.toString('utf8'))
        if (p.startsWith('/r2/')) return r2(req, res, raw, decodeURIComponent(p.split('/').slice(3).join('/')))
        if (p === '/render/render') return render(req, res, raw.toString('utf8'))
        res.writeHead(404).end()
      })
      .catch((e) => {
        console.log(`[manual] 模擬のエラー ${p}: ${e.message}`)
        if (!res.headersSent) res.writeHead(500).end()
      })
  })
})
server.listen(Number(env.MANUAL_MOCK_PORT), '127.0.0.1', () => console.log(`[manual] 外のサービスの模擬: http://127.0.0.1:${env.MANUAL_MOCK_PORT}`))
