// テロップ（画面の下の半透明の帯＋白い文字）と章カードの画像を作る（HTML をブラウザで描いて PNG にする）。
// 元: Instagram自動投稿エージェント engine/src/video/render.ts の字幕・カードの考え方（ffmpeg の drawtext ではなく画像で重ねる）
// 情報セキュリティ教育ツール用：上の帯に「サンプルデータ」の表示（いつも出す）、カードの下に動画の名前、ポイントのカードにナレーションのクレジット
import brand from '../../lib/brand.json' with { type: 'json' } // サービス名（アプリと同じ1か所）
import { chromium } from 'playwright'
import { writeFileSync } from 'node:fs'

const FONT = `'Yu Gothic UI','Yu Gothic','Meiryo',sans-serif`
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** テロップの大きさ・位置（1920×1080 の画面に対して） */
export const CAPTION = { font: 40, lineH: 58, padX: 34, padY: 16, margin: 26 }
/** 3D の画面の左のパネルの幅（caption_align: view のとき、3D の部分の中央に置く） */
export const LEFT_PANEL = 256
/** 右の一覧（候補・メモ・土量）の幅（CSS px） */
export const RIGHT_PANEL = 416
/** 上の帯（章名＋今の操作名）の高さ。録画の画面はこの下に縮めて置く（帯を画面に重ねない） */
export const BAND_H = 56
/** 録画の画面を置く場所（16:9 のまま 1024 の高さに縮め、左右は帯と同じ色で埋める） */
export const SCREEN = { x: 50, y: BAND_H, w: 1820, h: 1024 }
export const SCREEN_SCALE = SCREEN.w / 1920
const NAVY = '#0f2a44'
export const MANUAL_TITLE = `${brand.service_name} 操作マニュアル`
/** 画面のデータが架空であることの表示（帯の右・カードの下に、いつも出す） */
export const SAMPLE_NOTICE = '画面はサンプルデータです'

/** 章の番号の表示（付録はそのまま） */
export const chapterNo = (s) => (!/^\d+$/.test(String(s.chapter)) ? String(s.chapter) : String(Number(s.chapter)))
export const chapterLabel = (s) => (!/^\d+$/.test(String(s.chapter)) ? String(s.chapter) : `第${Number(s.chapter)}章`)
/** 小見出しの番号（5-3・付録-1） */
export const sectionNo = (s, k) => `${chapterNo(s)}-${k + 1}`

const BAND_CSS = `#band{position:absolute;left:0;top:0;width:1920px;height:${BAND_H}px;box-sizing:border-box;padding:0 40px;
  display:flex;align-items:center;justify-content:space-between;background:linear-gradient(90deg,${NAVY} 0%,#1e3a5f 100%);
  border-bottom:3px solid #f97316;color:#fff;font-family:${FONT};font-weight:700;font-size:30px;line-height:1;white-space:nowrap}
  #band .bno{color:#fdba74;margin-right:18px;letter-spacing:.06em} #band .bsn{color:#fdba74;margin-right:14px}
  #band .smp{font-size:22px;font-weight:700;color:#0f2a44;background:#fde68a;border-radius:6px;padding:6px 12px;margin-right:26px}`
const bandInner = (s, right) =>
  `<div id="band"><div><span class="bno">${esc(chapterLabel(s))}</span>${esc(s.title)}</div><div><span class="smp">${esc(SAMPLE_NOTICE)}</span>${right ?? ''}</div></div>`
const secRight = (s, k) => `<span class="bsn">${esc(sectionNo(s, k))}</span>${esc(s.sections[k].title)}`

function captionHtml(text) {
  const lines = String(text).split('\n').map(esc).join('<br>')
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;background:transparent}
  #c{display:inline-block;background:rgba(17,24,39,.78);color:#fff;font-family:${FONT};font-weight:700;
     font-size:${CAPTION.font}px;line-height:${CAPTION.lineH}px;padding:${CAPTION.padY}px ${CAPTION.padX}px;border-radius:10px;
     letter-spacing:.02em;text-shadow:0 1px 2px rgba(0,0,0,.6);white-space:nowrap}
  </style></head><body><div id="c">${lines}</div></body></html>`
}

function cardHtml(kind, s, credit) {
  const no = chapterLabel(s)
  const base = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;width:1920px;height:1080px;font-family:${FONT};}
  body{background:linear-gradient(135deg,#0f2a44 0%,#1e3a5f 60%,#24496f 100%);color:#fff;display:flex;align-items:center;position:relative}
  ${BAND_CSS}
  .wrap{margin-left:180px;width:1560px}
  .no{font-size:44px;font-weight:700;color:#fdba74;letter-spacing:.08em}
  .t{font-size:96px;font-weight:800;margin:18px 0 34px;line-height:1.2}
  .s{font-size:44px;line-height:1.6;color:#dbe4ee}
  .bar{width:140px;height:8px;background:#f97316;border-radius:4px;margin-bottom:40px}
  .h{font-size:56px;font-weight:800;margin-bottom:44px}
  ul{margin:0;padding:0;list-style:none}
  li{font-size:50px;line-height:1.5;margin:0 0 26px;padding-left:62px;position:relative}
  li:before{content:"";position:absolute;left:8px;top:28px;width:22px;height:22px;border-radius:50%;background:#f97316}
  .foot{position:absolute;right:60px;bottom:40px;font-size:26px;color:#9fb3c8}
  .cred{position:absolute;left:60px;bottom:40px;font-size:26px;color:#9fb3c8}
  </style></head><body>`
  const foot =
    `<div class="foot">${esc(MANUAL_TITLE)}（${esc(SAMPLE_NOTICE)}）</div>` +
    (kind === 'points' && credit ? `<div class="cred">${esc(credit)}</div>` : '')
  // 章カードにも本編と同じ帯（右は、最初のカードは最初の小見出し、ポイントのカードは「まとめ」）
  const band = bandInner(s, kind === 'intro' ? secRight(s, 0) : 'まとめ')
  if (kind === 'intro')
    return `${base}${band}<div class="wrap"><div class="bar"></div><div class="no">${esc(no)}</div><div class="t">${esc(s.title)}</div><div class="s">${esc(s.summary)}</div></div>${foot}</body></html>`
  return `${base}${band}<div class="wrap"><div class="no">${esc(no)}　${esc(s.title)}</div><div class="bar" style="margin-top:22px"></div><div class="h">この章のポイント</div><ul>${s.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>${foot}</body></html>`
}

/** 本編の帯（小見出しごと）: 1920×BAND_H の PNG */
function bandHtml(s, k) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:1920px;height:${BAND_H}px;background:${NAVY}}
  ${BAND_CSS}</style></head><body>${bandInner(s, secRight(s, k))}</body></html>`
}

/** captions: [{text, file}] を透明の PNG に、bands: [{file}]（小見出しの順）を帯の PNG に、cards: intro・points を 1920×1080 の PNG に。テロップの大きさ {w,h} を返す */
export async function renderImages(script, captions, files, bands = [], { credit = null } = {}) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
    for (const c of captions) {
      await page.setContent(captionHtml(c.text))
      await page.evaluate(() => document.fonts.ready)
      const el = page.locator('#c')
      const b = await el.boundingBox()
      if (b.width > SCREEN.w - 2 * CAPTION.margin) throw new Error(`テロップが画面の幅を超えます: ${c.text}`)
      writeFileSync(c.file, await el.screenshot({ omitBackground: true }))
      c.w = Math.round(b.width)
      c.h = Math.round(b.height)
    }
    for (const [k, b] of bands.entries()) {
      await page.setContent(bandHtml(script, k))
      await page.evaluate(() => document.fonts.ready)
      const over = await page.evaluate(() => document.querySelector('#band').scrollWidth > 1920)
      if (over) throw new Error(`帯の文字が長すぎます: ${script.sections[k].title}`)
      writeFileSync(b.file, await page.locator('#band').screenshot())
    }
    for (const kind of ['intro', 'points']) {
      await page.setContent(cardHtml(kind, script, credit))
      await page.evaluate(() => document.fonts.ready)
      // 文字が切れていないか（はみ出し）
      const over = await page.evaluate(() =>
        [...document.querySelectorAll('.t,.s,li,.h,.no')].some((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().bottom > 1060),
      )
      if (over) throw new Error(`章カード（${kind}）の文字が切れています`)
      writeFileSync(files[kind], await page.screenshot())
    }
  } finally {
    await browser.close()
  }
}
