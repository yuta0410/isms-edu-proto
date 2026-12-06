// コマの一覧画像（コンタクトシート）: 動画から一定の間隔でコマを取り出し、時刻を付けて 3 列 × 4 行に並べる（目視の検査用）
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { probeDuration } from './render.mjs'

const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`

export async function contactSheets(video, outPrefix, { every = 4, tmp }) {
  const dur = probeDuration(video)
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  const times = []
  for (let t = 0.5; t < dur - 0.2; t += every) times.push(Math.round(t * 10) / 10)
  for (const [k, t] of times.entries())
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(t), '-i', video, '-frames:v', '1', '-vf', 'scale=640:360', '-q:v', '3', path.join(tmp, `s${String(k).padStart(4, '0')}.jpg`)])
  const files = readdirSync(tmp).filter((f) => f.endsWith('.jpg')).sort()
  const per = 12
  const pages = []
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1932, height: 1200 } })
    for (let p = 0; p * per < files.length; p++) {
      const cells = files.slice(p * per, p * per + per).map((f, i) => {
        const b64 = readFileSync(path.join(tmp, f)).toString('base64')
        return `<figure><img src="data:image/jpeg;base64,${b64}"><figcaption>${fmt(times[p * per + i])}</figcaption></figure>`
      })
      await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
        body{margin:0;background:#222;font-family:'Yu Gothic UI',sans-serif}
        .g{display:grid;grid-template-columns:repeat(3,640px);gap:4px;padding:4px}
        figure{margin:0;position:relative}img{display:block;width:640px;height:360px}
        figcaption{position:absolute;left:4px;top:4px;background:#000c;color:#ff0;font-size:20px;padding:0 6px}
        </style></head><body><div class="g">${cells.join('')}</div></body></html>`)
      const file = `${outPrefix}_${String(p + 1).padStart(2, '0')}.png`
      await page.locator('.g').screenshot({ path: file })
      pages.push(file)
    }
  } finally {
    await browser.close()
  }
  rmSync(tmp, { recursive: true, force: true })
  return pages
}
