// 台本どおりにブラウザを操作して録画する。
// 元: Instagram自動投稿エージェント engine/src/video/recorder.ts（recordBrowser・CURSOR_SCRIPT・stepCapture・waitForVisuals）
// 変えたところ:
// - 録画してよいホストは localhost（127.0.0.1）だけ。GET・HEAD 以外の外部への通信は止める（手元の Worker への
//   書き換え（メモ・案件・マスタ・アップロード・削除）だけは通す。ローカルの模擬 D1・R2 で、章の後で消える）
// - ログイン・パスワードの入力欄が出たら止める。ファイルの選択画面は台本の upload の時だけ
// - 追加: drag（マウスのドラッグ）・wheel（ホイール）。コマ送り（ページの時計を止めて 1/29.97 秒ずつ進める）で撮るので、
//   同じ台本から同じ動きになる。カーソルの丸印はドラッグ中もマウスの位置に合わせる
// - 追加: still（画面の上に説明のカードを重ねる。ログイン画面の説明・付録）、eval_view（3D の視点を決まった位置へ）
// - 記録: 各ステップの開始・終了の時刻（テロップの時刻に使う）と、読み込み中で切る区間（cut）
// 情報セキュリティ教育ツール用に変えたところ:
// - 録画の前に、台本の login の人で手元のサーバーにログインしておく（パスワードは録画のたびの乱数。画面・ログに出さない）
// - ログアウト（/api/auth/sign-out・ログアウトのボタン・ログインの印のクッキーが消える）を検知したら止める
// - 確認のダイアログ（confirm）は、台本に「confirm: ok」と書いた手順でだけ OK を押す。ほかのダイアログが出たら止める
// - 小見出しごとに、ナレーションが話し終わるまで次の小見出しへ進まない（切る区間を除いた、仕上がりの時間で測る）
// - goto に {link:名前}（サンプルデータの受講リンク）・{invite}（招待メールのリンク）・{mail:件名の一部}（録画中に送ったメールのリンク）
import { chromium } from 'playwright'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ASSETS, ROOT, STEP_MS } from './paths.mjs'
import { BASE } from './server.mjs'
import { LEAD, TAIL } from './narration.mjs'

const LOGIN = { oem: { email: 'unei@example.test', secret: 'oem' }, admin: { email: 'kanri@example.test', secret: 'admin' } }
/** 押さないボタン（ログアウト） */
const LOGOUT_SELECTOR = '[data-testid=logout], [data-testid=learner-logout]'

/** 録画中に取り込んだメール（送っていない）から、件名に合う最後のメールの、このサーバーへのリンク（パスと ?以降） */
export function mailLink(mailLog, subjectPart) {
  if (!existsSync(mailLog)) throw new Error('メールがまだありません')
  const rows = readFileSync(mailLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const m = rows.reverse().find((r) => !subjectPart || r.subject.includes(subjectPart))
  if (!m) throw new Error(`件名に「${subjectPart}」を含むメールがありません`)
  const url = [...m.text.matchAll(/https?:\/\/[^\s）)」]+/g)].map((x) => new URL(x[0])).find((u) => u.origin === BASE)
  if (!url) throw new Error('メールに、このサーバーへのリンクがありません')
  return url.pathname + url.search
}

export const easeInOut = (t) => {
  const x = Math.min(1, Math.max(0, t))
  return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2
}

/** 操作の位置を示す丸印とクリックの輪（ページの上に重ねるだけ。クリックは通す） */
const CURSOR_SCRIPT = `(() => {
  const css = "position:fixed;left:0;top:0;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;pointer-events:none;z-index:2147483647;";
  const make = () => {
    if (document.getElementById("__rec_cursor")) return;
    const c = document.createElement("div");
    c.id = "__rec_cursor";
    c.style.cssText = css + "background:rgba(255,255,255,.35);border:3px solid rgba(234,88,12,.95);box-shadow:0 0 0 2px rgba(0,0,0,.35);" +
      "opacity:0;transform:translate(960px,540px);transition:transform .55s cubic-bezier(.4,0,.2,1),opacity .3s";
    document.documentElement.appendChild(c);
  };
  window.__recMove = (x, y, instant) => { make(); const c = document.getElementById("__rec_cursor");
    c.style.transition = instant ? "opacity .3s" : "transform .55s cubic-bezier(.4,0,.2,1),opacity .3s";
    c.style.opacity = "1"; c.style.transform = "translate(" + x + "px," + y + "px)"; };
  window.__recHide = () => { const c = document.getElementById("__rec_cursor"); if (c) c.style.opacity = "0"; };
  window.__recPress = (on) => { const c = document.getElementById("__rec_cursor"); if (c) c.style.background = on ? "rgba(234,88,12,.45)" : "rgba(255,255,255,.35)"; };
  window.__recTap = () => { const c = document.getElementById("__rec_cursor"); if (!c) return;
    const r = document.createElement("div"); const m = c.style.transform;
    r.style.cssText = css + "border:3px solid rgba(234,88,12,.9);transform:" + m + " scale(1);transition:transform .45s ease-out,opacity .45s ease-out";
    document.documentElement.appendChild(r);
    requestAnimationFrame(() => requestAnimationFrame(() => { r.style.transform = m + " scale(2.4)"; r.style.opacity = "0"; }));
    setTimeout(() => r.remove(), 650); };
  window.__recStill = (html) => { let d = document.getElementById("__rec_still");
    if (!html) { if (d) d.remove(); return; }
    if (!d) { d = document.createElement("div"); d.id = "__rec_still"; document.documentElement.appendChild(d); }
    d.style.cssText = "position:fixed;inset:0;z-index:2147483646;"; d.innerHTML = html; };
})();`

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** still（説明のカード）の HTML。画面の上に重ねる */
export function stillHtml(st, scale = 1) {
  const lines = (st.lines ?? []).map((l) => `<li>${esc(l)}</li>`).join('')
  const img = st.image ? `<div class="ph">${esc(st.image)}</div>` : ''
  return `<div style="position:absolute;inset:0;background:#f4f5f7;display:flex;align-items:center;justify-content:center;font-family:'Yu Gothic UI','Meiryo',sans-serif;color:#1f2937">
  <div style="zoom:${(1 / scale).toFixed(4)};width:1480px;background:#fff;border:1px solid #d1d5db;border-radius:14px;padding:56px 72px;box-shadow:0 8px 30px rgba(0,0,0,.08)">
    ${st.tag ? `<div style="display:inline-block;font-size:24px;font-weight:700;color:#9a3412;background:#ffedd5;border-radius:6px;padding:4px 14px;margin-bottom:18px">${esc(st.tag)}</div>` : ''}
    <div style="font-size:56px;font-weight:800;margin-bottom:28px">${esc(st.title ?? '')}</div>
    ${img ? `<div style="border:2px dashed #9ca3af;border-radius:10px;padding:28px;margin-bottom:24px;font-size:28px;color:#4b5563;background:#f9fafb">${esc(st.image)}</div>` : ''}
    <ul style="font-size:37px;line-height:1.7;margin:0;padding-left:1.2em">${lines}</ul>
  </div></div>`
}

export class RecordingStopped extends Error {}

/**
 * 台本を録画する。戻り値: { frames: [{file, t}], steps: [{i, start, end}], cuts: [{start, end, note}], end, log }
 * t は秒（コマ送りの撮影にかかった実時間を除いた、仕上がりの時刻）
 */
export async function record(script, { workDir, secrets, mailLog, narr = null, fast = false }) {
  const speed = fast ? 0.05 : 1
  const vp = script.viewport
  const framesDir = path.join(workDir, 'frames')
  rmSync(framesDir, { recursive: true, force: true })
  mkdirSync(framesDir, { recursive: true })
  const gpu = process.env.MANUAL_SWIFTSHADER
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']
  // 動画（H.264）を再生する章は、インストール済みの Chrome（chromium には H.264 がない）
  const browser = await chromium.launch({
    ...(script.browser === 'chrome' ? { channel: 'chrome' } : {}),
    args: ['--force-device-scale-factor=1', '--force-color-profile=srgb', '--hide-scrollbars', '--lang=ja-JP', ...gpu],
  })
  const frames = []
  const stepsLog = []
  const cuts = []
  const blocked = []
  const hosts = {}
  const stepped = []
  const warnings = []
  let removed = 0
  let stepping = false
  let closed = false
  let stopReason
  const stop = (r) => (stopReason ??= r)
  const now = () => Date.now() / 1000 - removed
  let tStart = now()
  const rel = (t) => Math.round((t - tStart) * 1000) / 1000
  try {
    const ctx = await browser.newContext({
      viewport: vp,
      deviceScaleFactor: script.scale ?? 1,
      acceptDownloads: true,
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
    })
    await ctx.addInitScript(CURSOR_SCRIPT)
    // 録画の前にログインしておく（画面には出ない。録画する画面からはパスワードが見えない）
    let authCookies = []
    if (script.login && script.login !== 'none') {
      const who = LOGIN[script.login]
      const r = await ctx.request.post(`${BASE}/api/auth/sign-in/email`, {
        data: { email: who.email, password: secrets.passwords[who.secret] },
        headers: { origin: BASE },
      })
      if (!r.ok()) throw new Error(`録画の前のログインができません（${r.status()}）`)
      authCookies = (await ctx.cookies(BASE)).map((c) => c.name)
      if (!authCookies.length) throw new Error('ログインの印（クッキー）がありません')
    }
    let allowConfirm = false
    const onDialog = (d) => {
      if (allowConfirm && d.type() === 'confirm') {
        allowConfirm = false
        void d.accept().catch(() => undefined)
        return
      }
      stop(`台本にないダイアログが出ました（${d.type()}：${d.message().slice(0, 60)}）`)
      void d.dismiss().catch(() => undefined)
    }
    // 印刷の画面（指摘書 PDF など）は開かない
    await ctx.addInitScript('window.print = () => undefined;')
    // welcome_seen: 最初の案内（3D の画面の「ようこそ」）を出さない。ツールの画面を開く章で、案内が上に重なるのを防ぐ
    if (script.welcome_seen) await ctx.addInitScript("try { localStorage.setItem('welcomeSeen', '1') } catch {}")
    await ctx.clock.install()
    // 通信の見張り: 録画してよいのは localhost だけ。外部は GET・HEAD だけ（ページの移動は外部へは行かない）
    await ctx.route('**/*', async (route) => {
      const req = route.request()
      let host = ''
      try {
        host = new URL(req.url()).hostname
      } catch {
        return route.continue()
      }
      if (host) {
        const h = (hosts[host] ??= { count: 0, methods: [] })
        h.count++
        if (!h.methods.includes(req.method())) h.methods.push(req.method())
      }
      const local = host === '127.0.0.1' || host === 'localhost'
      if (local && /\/api\/auth\/sign-out/.test(req.url())) {
        stop('ログアウトしようとしました（台本では押さない）')
        return route.abort('blockedbyclient')
      }
      if (!local && !['GET', 'HEAD', 'OPTIONS'].includes(req.method())) {
        blocked.push({ t: rel(now()), method: req.method(), url: req.url().slice(0, 160), reason: '外部へデータを送る通信' })
        return route.abort('blockedbyclient')
      }
      if (!local && req.resourceType() === 'document') {
        blocked.push({ t: rel(now()), method: req.method(), url: req.url().slice(0, 160), reason: '録画してよい場所（localhost）の外' })
        if (req.frame().parentFrame() === null) stop(`localhost の外へ移ろうとしました: ${req.url()}`)
        return route.abort('blockedbyclient')
      }
      return route.continue()
    })
    let uploadAllowed = false
    ctx.on('page', (p) => {
      p.on('dialog', onDialog)
      p.on('download', (d) => void d.delete().catch(() => undefined))
    })
    const page = await ctx.newPage()
    page.on('filechooser', () => {
      if (!uploadAllowed) stop('ファイルの選択画面が出ました（台本の upload の時だけ）')
    })
    page.on('download', (d) => void d.delete().catch(() => undefined))
    const pageErrors = []
    page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 200)))

    const cdp = await ctx.newCDPSession(page)
    const scOpts = { format: 'jpeg', quality: 90, maxWidth: Math.round(vp.width * (script.scale ?? 1)), maxHeight: Math.round(vp.height * (script.scale ?? 1)), everyNthFrame: 1 }
    const pushFrame = (buf, t) => {
      const file = path.join(framesDir, `f${String(frames.length).padStart(6, '0')}.jpg`)
      writeFileSync(file, buf)
      frames.push({ file, t })
    }
    cdp.on('Page.screencastFrame', (f) => {
      void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined)
      if (closed || stepping) return
      pushFrame(Buffer.from(f.data, 'base64'), (f.metadata.timestamp ?? Date.now() / 1000) - removed)
    })
    await cdp.send('Page.startScreencast', scOpts)

    // コマ送り: 画面配信を止め、ページの時計を止めて、1 コマごとに before(k) → 時計を 1/29.97 秒進める → 画面を保存
    const stepCapture = async (n, note, before) => {
      stepping = true
      await cdp.send('Page.stopScreencast').catch(() => undefined)
      const real0 = Date.now() / 1000
      const v0 = now()
      for (let margin = 50; ; margin *= 2) {
        const fakeNow = await page.evaluate(() => Date.now())
        try {
          await ctx.clock.pauseAt(fakeNow + margin)
          break
        } catch (e) {
          if (margin >= 3200 || !/to the past/.test(e.message)) throw e
        }
      }
      try {
        for (let k = 0; k < n; k++) {
          await before(k)
          if (stopReason) throw new RecordingStopped(stopReason)
          await ctx.clock.runFor(STEP_MS)
          const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 })
          pushFrame(Buffer.from(shot.data, 'base64'), v0 + (k * STEP_MS) / 1000)
        }
      } finally {
        await ctx.clock.resume().catch(() => undefined)
        const realDur = Date.now() / 1000 - real0
        stepped.push({ start: rel(v0), end: rel(v0 + (n * STEP_MS) / 1000), frames: n, ms_per_frame: Math.round((realDur * 1000) / Math.max(1, n)), note })
        removed += realDur - (n * STEP_MS) / 1000
        stepping = false
        await cdp.send('Page.startScreencast', scOpts).catch(() => undefined)
      }
    }

    // 選択子か座標 [x, y] → 画面の座標
    const pointOf = async (target) => {
      if (Array.isArray(target)) return { x: target[0], y: target[1] }
      if (target && typeof target.boundingBox === 'function') {
        const b = await target.boundingBox({ timeout: 10_000 })
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      }
      // { selector, offset: [dx, dy] }: 要素の中心からずらした位置（3D の名札の下の宅地など）
      if (typeof target === 'object') {
        const c = await pointOf(target.selector)
        return { x: c.x + (target.offset?.[0] ?? 0), y: c.y + (target.offset?.[1] ?? 0) }
      }
      const loc = page.locator(target).first()
      await loc.scrollIntoViewIfNeeded({ timeout: 10_000 }).catch(() => undefined)
      const b = await loc.boundingBox({ timeout: 10_000 })
      if (!b) throw new Error(`見つからない: ${target}`)
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }
    const moveCursor = async (p, wait = 650) => {
      await page.evaluate(({ x, y }) => window.__recMove?.(x, y, false), p).catch(() => undefined)
      await page.mouse.move(p.x, p.y)
      await page.waitForTimeout(wait)
    }
    const tap = async () => {
      await page.evaluate(() => window.__recTap?.()).catch(() => undefined)
      await page.waitForTimeout(200)
    }
    // 読み込みが落ち着くまで（この区間は動画から切る）
    const ready = async (note, sel) => {
      const s = now()
      await page.waitForLoadState('domcontentloaded').catch(() => undefined)
      if (sel) await page.locator(sel).first().waitFor({ timeout: 45_000 })
      await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => warnings.push(`${note}: 通信が落ち着かない`))
      await page.evaluate(() => document.fonts.ready).catch(() => undefined)
      await page.waitForTimeout(1200)
      cuts.push({ start: rel(s), end: rel(now()), note })
      cutTotal += rel(now()) - rel(s)
    }
    let cutTotal = 0
    const edited = () => rel(now()) - cutTotal
    // ナレーション: 小見出しの始まり（仕上がりの時刻）と、話し終わるまでの長さ
    const narrWaits = []
    let secOpen = null
    const finishSection = async () => {
      if (!secOpen || !narr || fast) return
      const need = LEAD + (narr.sections[secOpen.k]?.duration ?? 0) + TAIL
      const el = edited() - secOpen.at
      if (el < need) {
        await page.waitForTimeout((need - el) * 1000)
        narrWaits.push({ section: secOpen.k, waited: Math.round((need - el) * 100) / 100 })
      }
    }
    const resolvePath = (g) => {
      if (g.startsWith('/')) return g
      const [, kind, arg] = /^\{(\w+):?([^}]*)\}$/.exec(g) ?? []
      if (kind === 'link') {
        if (!secrets.links[arg]) throw new Error(`受講リンク ${arg} がありません`)
        return secrets.links[arg]
      }
      if (kind === 'invite') return secrets.invite.path
      if (kind === 'mail') return mailLink(mailLog, arg)
      throw new Error(`goto の指定が読めません: ${g}`)
    }

    tStart = now()
    let curStep = -1
    try {
    for (const [i, st] of script.steps.entries()) {
      curStep = i
      if (process.env.REC_DEBUG) process.stderr.write(`[rec ${rel(now())}s] ${i}: ${JSON.stringify(st).slice(0, 120)}\n`)
      if (st.section !== undefined) {
        await finishSection()
        secOpen = { k: script.sections.findIndex((x) => x.step === i), at: edited() }
      }
      const s0 = rel(now())
      const cutBefore = cutTotal
      if (st.goto) {
        await page.goto(BASE + resolvePath(st.goto), { waitUntil: 'domcontentloaded', timeout: 60_000 })
        await ready(`ページを開く: ${st.goto}`, 'body')
      } else if (st.wait !== undefined) {
        await page.waitForTimeout(st.wait * 1000 * speed)
      } else if (st.wait_for) {
        // 表示を待つ（AI の生成・書き出しの完了など）。cut なら待った区間を動画から切る
        const s = now()
        await page.locator(st.wait_for).first().waitFor({ state: 'visible', timeout: 120_000 })
        await page.waitForTimeout(600)
        if (st.cut) {
          cuts.push({ start: rel(s), end: rel(now()), note: `表示を待つ: ${st.wait_for}` })
          cutTotal += rel(now()) - rel(s)
        }
      } else if (st.click) {
        if (typeof st.click === 'string' && (await page.locator(st.click).first().evaluate((el, sel) => el.matches(sel) || !!el.closest(sel), LOGOUT_SELECTOR).catch(() => false)))
          throw new RecordingStopped('ログアウトのボタンを押そうとしました（台本では押さない）')
        allowConfirm = st.confirm === 'ok'
        // 新しいタブで開くリンク（中身を見る・PDF）は、録画している同じタブで開く
        if (typeof st.click === 'string')
          await page.locator(st.click).first().evaluate((el) => el.closest('a')?.removeAttribute('target')).catch(() => undefined)
        const p = await pointOf(st.click)
        await moveCursor(p)
        await tap()
        // 座標 [x, y] のときは、その位置をクリック（3D の中の要素など）
        if (typeof st.click !== 'string') await page.mouse.click(p.x, p.y)
        else await page.locator(st.click).first().click({ timeout: 10_000 })
        if (st.cut) await ready(`クリック後の読み込み: ${JSON.stringify(st.click)}`, typeof st.cut === 'string' ? st.cut : undefined)
        else await page.waitForTimeout(300)
        if (allowConfirm) {
          // confirm: ok と書いたのに確認のダイアログが出なかった（画面が変わった？）
          await page.waitForTimeout(500)
          if (allowConfirm) throw new RecordingStopped(`確認のダイアログが出ませんでした: ${st.click}`)
        }
      } else if (st.hover) {
        const p = await pointOf(st.hover)
        await moveCursor(p, 400)
        // 本物のマウスも同じ位置へ（pointer-events:none の要素でも止まらないよう、hover() は使わない）
        await page.mouse.move(p.x, p.y)
        await page.waitForTimeout(400)
      } else if (st.type) {
        const p = await pointOf(st.type.selector)
        await moveCursor(p)
        await tap()
        const loc = page.locator(st.type.selector).first()
        let text = st.type.text
        if (st.type.secret !== undefined) {
          // パスワード：伏せ字の入力欄だけ（画面には ●●● と出る）。値は録画のたびの乱数
          if ((await loc.getAttribute('type')) !== 'password') throw new RecordingStopped('パスワードを、伏せ字でない入力欄に入れようとしました')
          text = secrets.passwords[st.type.secret]
          if (!text) throw new Error(`パスワード ${st.type.secret} がありません`)
        }
        await loc.click()
        // 日付の入力欄は、文字を打たずに値を入れる（ブラウザの日付の入力は打鍵の順番が環境で違う）
        if ((await loc.getAttribute('type')) === 'date') await loc.fill(String(text))
        else {
          if (st.type.clear !== false) await loc.fill('')
          await loc.pressSequentially(String(text), { delay: (st.type.delay ?? 90) * (fast ? 0.1 : 1) })
        }
        await page.waitForTimeout(300)
      } else if (st.select) {
        const p = await pointOf(st.select.selector)
        await moveCursor(p)
        await tap()
        await page.locator(st.select.selector).first().selectOption(st.select.value !== undefined ? { value: String(st.select.value) } : { label: st.select.label })
        await page.waitForTimeout(400)
      } else if (st.press) {
        await page.keyboard.press(st.press)
        await page.waitForTimeout(300)
      } else if (st.upload) {
        const p = await pointOf(st.upload.selector)
        await moveCursor(p)
        await tap()
        uploadAllowed = true
        await page.locator(st.upload.input ?? 'input[type=file]').first().setInputFiles(path.join(ASSETS, st.upload.file))
        uploadAllowed = false
        await page.waitForTimeout(500)
      } else if (st.scroll_to) {
        await page.locator(st.scroll_to).first().evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
        await page.waitForTimeout(500)
      } else if (st.scroll) {
        // 要素の中を、ゆっくりスクロールする（コマ送り）
        const sel = st.scroll.selector
        const by = st.scroll.by
        const n = Math.max(2, Math.round(((st.scroll.seconds ?? 1.5) * 1000) / STEP_MS))
        const y0 = await page.locator(sel).first().evaluate((el) => el.scrollTop)
        await stepCapture(n, `スクロール ${sel} ${by}px`, async (k) => {
          await page.locator(sel).first().evaluate((el, y) => (el.scrollTop = y), Math.round(y0 + by * easeInOut(k / (n - 1))))
        })
      } else if (st.drag) {
        // マウスのドラッグ（コマ送り）: 押す → 少しずつ動かす → 離す。button: left（回す）・right（動かす）
        const d = st.drag
        const p0 = await pointOf(d.from ?? d.at)
        const button = d.button ?? 'left'
        const sec = d.seconds ?? 2
        const n = Math.max(4, Math.round((sec * 1000) / STEP_MS))
        const hold = Math.round(((d.hold ?? 0.6) * 1000) / STEP_MS)
        await moveCursor(p0)
        await stepCapture(n + hold + 2, `ドラッグ（${button}）${JSON.stringify(d.by)}・${sec}秒`, async (k) => {
          if (k === 0) {
            await page.mouse.move(p0.x, p0.y)
            await page.mouse.down({ button })
            await page.evaluate(() => window.__recPress?.(true))
            return
          }
          if (k <= n) {
            const e = easeInOut(k / n)
            const x = p0.x + d.by[0] * e
            const y = p0.y + d.by[1] * e
            await page.mouse.move(x, y)
            await page.evaluate(({ x, y }) => window.__recMove?.(x, y, true), { x, y })
          } else if (k === n + 1) {
            await page.mouse.up({ button })
            await page.evaluate(() => window.__recPress?.(false))
          }
        })
      } else if (st.wheel) {
        // ホイール（コマ送り）: dy が負なら拡大（手前へ回す）、正なら縮小。少しずつ分けて送る
        const w = st.wheel
        const p0 = await pointOf(w.at ?? [Math.round(vp.width * 0.58), Math.round(vp.height * 0.5)])
        const sec = w.seconds ?? 1.5
        const n = Math.max(4, Math.round((sec * 1000) / STEP_MS))
        const hold = Math.round(((w.hold ?? 0.8) * 1000) / STEP_MS)
        const ticks = Math.max(1, Math.round(Math.abs(w.dy) / 100))
        const every = Math.max(1, Math.floor(n / ticks))
        await moveCursor(p0)
        let sent = 0
        await stepCapture(n + hold, `ホイール ${w.dy}・${sec}秒`, async (k) => {
          if (k % every === 0 && sent < ticks) {
            await page.mouse.wheel(0, Math.sign(w.dy) * 100)
            sent++
          }
        })
      } else if (st.still) {
        // 説明のカードを画面に重ねる（seconds の間）
        await page.evaluate(() => window.__recHide?.())
        await page.evaluate((h) => window.__recStill(h), stillHtml(st.still, script.scale ?? 1))
        await page.waitForTimeout((st.still.seconds ?? 6) * 1000 * speed)
        if (st.still.keep !== true) await page.evaluate(() => window.__recStill(''))
      } else if (st.answer_quiz) {
        // 確認テストに答える：サンプルの教材（standard-review/<course>.json）の正解を使い、wrong の問（問題文の一部）だけ別の選択肢を選ぶ。
        // 問題と選択肢の順番は受けるたびに変わるので、画面の文言で選ぶ
        const a = st.answer_quiz
        const deck = JSON.parse(readFileSync(path.join(ROOT, 'standard-review', `${a.course}.json`), 'utf8'))
        const shown = await page.locator('button').allInnerTexts()
        let k = 0
        for (const q of deck.quiz) {
          const wrong = k < (a.wrong ?? 0)
          const pick = wrong ? q.options[(q.answer_index + 1) % q.options.length] : q.options[q.answer_index]
          if (!shown.some((t) => t.includes(pick.trim()))) continue
          k++
          const btn = page.locator('button', { hasText: pick }).first()
          await btn.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
          await page.waitForTimeout(250 * speed + 50)
          const p = await pointOf(btn)
          await moveCursor(p, fast ? 50 : 500)
          await tap()
          await btn.click()
          await page.waitForTimeout((a.seconds ?? 1.2) * 1000 * speed)
        }
        if (k !== deck.quiz.length) throw new Error(`確認テストの問題が見つかりません（${k}/${deck.quiz.length}）`)
      } else if (st.eval_view) {
        // 3D の視点を決まった位置へ（画面のテスト用の関数 __lookAt。データは変えない）
        const v = st.eval_view
        await page.evaluate((a) => window.__lookAt?.(...a), v)
        await page.waitForTimeout(1500)
      }
      if (stopReason) throw new RecordingStopped(stopReason)
      if (authCookies.length) {
        const have = (await ctx.cookies(BASE)).map((c) => c.name)
        if (!authCookies.every((n) => have.includes(n))) throw new RecordingStopped('ログアウトされました（ログインの印のクッキーが消えた）')
      }
      // setup: 準備の手順（受講を始める など）。手順まるごと動画から切る
      if (st.setup) {
        const inner = cutTotal - cutBefore
        cuts.push({ start: s0, end: rel(now()), note: `準備: ${JSON.stringify(st).slice(0, 60)}` })
        cutTotal += rel(now()) - s0 - inner
      }
      stepsLog.push({ i, start: s0, end: rel(now()) })
    }
    } catch (e) {
      // 止まった手順と、その時の画面（台本を直すため。.work の中だけ）
      await page.screenshot({ path: path.join(workDir, 'fail.png') }).catch(() => undefined)
      e.message = `手順 ${curStep}（${JSON.stringify(script.steps[curStep] ?? {}).slice(0, 140)}）: ${e.message}`
      throw e
    }
    await finishSection()
    await page.waitForTimeout(400)
    const tEnd = now()
    closed = true
    await cdp.send('Page.stopScreencast').catch(() => undefined)
    const log = {
      chapter: script.id,
      viewport: vp,
      frames: frames.length,
      duration: rel(tEnd),
      steps: stepsLog,
      cuts,
      stepped,
      hosts,
      blocked,
      warnings,
      page_errors: pageErrors,
      narration_waits: narrWaits,
    }
    return { frames: frames.map((f) => ({ ...f, t: rel(f.t) })), log, end: rel(tEnd) }
  } finally {
    closed = true
    await browser.close().catch(() => undefined)
  }
}
