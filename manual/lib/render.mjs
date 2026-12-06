// 録画のコマ・テロップ・章カードを、章の動画（1920×1080・29.97fps・H.264・無音の音声・faststart）にする。
// 元: Instagram自動投稿エージェント engine/src/video/encode-frames.ts（pickFrames: 29.97fps の各コマに表示中のコマを選んで
//     ffmpeg へ渡す）と render.ts（ffmpeg の呼び出し）。AI の編集指示は使わず、録画の記録（ステップの時刻・切る区間）から決める
// 情報セキュリティ教育ツール用に変えたところ：無音の代わりにナレーション（小見出しごと・最初とポイントのカード）を置き、研修動画と同じ
// 音量（-15 LUFS）に合わせる。カードの長さはナレーションに合わせて伸ばす
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { FPS } from './paths.mjs'
import { CAPTION, LEFT_PANEL, RIGHT_PANEL, SCREEN, SCREEN_SCALE, sectionNo, renderImages } from './overlay.mjs'
import { LEAD, TAIL, mixTimeline, normalizeLoudness } from './narration.mjs'

export const INTRO_SEC = 3
export const POINTS_SEC = 4
/** カードの長さ（ナレーションが入りきる長さに伸ばす） */
export const cardSeconds = (narr) => ({
  intro: Math.max(INTRO_SEC, narr?.intro ? LEAD + narr.intro.duration + TAIL : 0),
  points: Math.max(POINTS_SEC, narr?.points ? LEAD + narr.points.duration + TAIL + 0.6 : 0),
})
const W = 1920
const H = 1080

/** 切る区間（読み込み中）を除いた、残す区間 */
export function keepRanges(end, cuts) {
  const cs = [...cuts].sort((a, b) => a.start - b.start)
  const out = []
  let t = 0
  for (const c of cs) {
    if (c.start > t) out.push([t, Math.min(c.start, end)])
    t = Math.max(t, c.end)
  }
  if (t < end) out.push([t, end])
  return out.filter(([a, b]) => b - a > 0.02)
}

/** 録画の時刻 → 仕上がりの時刻（切った区間の中は、その区間の始まりに寄せる） */
export function toEdited(keep, t) {
  let acc = 0
  for (const [a, b] of keep) {
    if (t < a) return acc
    if (t <= b) return acc + (t - a)
    acc += b - a
  }
  return acc
}
/** 仕上がりの時刻 → 録画の時刻 */
export function toOrig(keep, te) {
  let acc = 0
  for (const [a, b] of keep) {
    if (te <= acc + (b - a)) return a + (te - acc)
    acc += b - a
  }
  return keep.length ? keep[keep.length - 1][1] : 0
}

/** 台本の caption と録画の時刻から、テロップの出る時刻（仕上がりの時刻）を決める */
export function captionTimes(script, log, keep, end) {
  const steps = script.steps
  const out = []
  const startOf = (i) => log.steps.find((s) => s.i === i)
  for (const [i, st] of steps.entries()) {
    if (st.caption === undefined) continue
    const s = startOf(i)
    let tEnd = end
    if (st.caption_mode === 'step') tEnd = s.end
    else
      for (let j = i + 1; j < steps.length; j++)
        if (steps[j].caption !== undefined || steps[j].caption_clear) {
          tEnd = startOf(j).start
          break
        }
    const a = toEdited(keep, s.start)
    const b = toEdited(keep, tEnd)
    out.push({
      step: i,
      text: st.caption,
      start: Math.round(a * 1000) / 1000,
      end: Math.round(b * 1000) / 1000,
      pos: st.caption_pos ?? script.caption_pos ?? 'bottom',
      align: st.caption_align ?? script.caption_align ?? 'center',
    })
  }
  return out
}

/** テロップの位置（帯の下の、縮めた録画の画面の中で決める。k = 画面の CSS px → 仕上がりの px） */
function placeOf(c, scale = 1) {
  const { x: X, y: Y, w: SW, h: SH } = SCREEN
  const k = scale * SCREEN_SCALE
  const x =
    c.align === 'left'
      ? X + CAPTION.margin
      : c.align === 'right'
        ? X + SW - c.w - CAPTION.margin
        : c.align === 'beside'
          ? // 右の一覧が開いているとき: 一覧の左に寄せる（一覧を隠さない）
            Math.max(X + CAPTION.margin, Math.round(X + SW - RIGHT_PANEL * k - c.w - CAPTION.margin))
        : c.align === 'view'
          ? Math.round(X + LEFT_PANEL * k + (SW - LEFT_PANEL * k - c.w) / 2)
          : Math.round(X + (SW - c.w) / 2)
  // 上に置くときは、画面の上部のボタン（高さ 48px）の下
  const y = c.pos === 'top' ? Math.round(Y + 48 * k + 16) : Y + SH - c.h - CAPTION.margin
  return { x, y }
}

/** 小見出し（台本の section）の始まる時刻。本編の時刻と、章の動画の時刻（最初の小見出しは章の頭＝カードから） */
export function sectionTimes(script, log, keep, introSec = INTRO_SEC) {
  return script.sections.map((sec, k) => {
    const s = log.steps.find((x) => x.i === sec.step)
    const body = k === 0 ? 0 : Math.round(toEdited(keep, s.start) * 1000) / 1000
    return { no: sectionNo(script, k), title: sec.title, body, start: k === 0 ? 0 : Math.round((introSec + body) * 1000) / 1000 }
  })
}

/** 章の動画を書き出す */
export async function renderChapter(script, rec, { workDir, outFile, narr }) {
  const { frames, log, end } = rec
  const keep = keepRanges(end, log.cuts)
  const bodyDur = keep.reduce((s, [a, b]) => s + (b - a), 0)
  const caps = captionTimes(script, log, keep, end)
  const cardSec = cardSeconds(narr)
  const INTRO = cardSec.intro
  const POINTS = cardSec.points
  const secs = sectionTimes(script, log, keep, INTRO)
  const imgDir = path.join(workDir, 'img')
  mkdirSync(imgDir, { recursive: true })
  caps.forEach((c, k) => (c.file = path.join(imgDir, `cap${String(k).padStart(2, '0')}.png`)))
  const bands = secs.map((sc, k) => ({
    file: path.join(imgDir, `band${k}.png`),
    start: sc.body,
    end: k + 1 < secs.length ? secs[k + 1].body : bodyDur + 1,
  }))
  const cards = { intro: path.join(imgDir, 'intro.png'), points: path.join(imgDir, 'points.png') }
  await renderImages(script, caps, cards, bands, { credit: narr?.credit ?? null })
  for (const c of caps) Object.assign(c, placeOf(c, script.scale ?? 1))

  // 本編の各コマ（29.97fps）に使う録画のコマ
  const n = Math.max(1, Math.round(bodyDur * FPS))
  const pick = []
  let fi = 0
  for (let j = 0; j < n; j++) {
    const t = toOrig(keep, j / FPS + 0.0005)
    while (fi + 1 < frames.length && frames[fi + 1].t <= t) fi++
    pick.push(fi)
  }
  // メモリを使わないよう 3 回に分けて書き出す（本編・最初のカード・ポイントのカード）→ 再エンコードせずにつなぐ。
  // 1 本の filter の concat だと、カードの間に本編のコマ（パイプ）と字幕の入力が溜まり、2GB を超えることがあった
  const total = INTRO + bodyDur + POINTS
  const LOW = ['-threads', '2', '-filter_threads', '1', '-filter_complex_threads', '1']
  const ENC = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-r', '30000/1001', '-color_range', 'tv', '-x264-params', 'threads=2:lookahead-threads=1:rc-lookahead=10:sync-lookahead=0', '-an']
  const tmp = (n) => path.join(workDir, `part_${n}.mp4`)

  // 1) 本編: 録画のコマを 1 枚ずつパイプで渡し、字幕を重ねる
  const args = ['-hide_banner', '-loglevel', 'error', '-y', ...LOW]
  args.push('-thread_queue_size', '8', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', '30000/1001', '-i', '-')
  for (const b of bands) args.push('-loop', '1', '-framerate', '30000/1001', '-t', String(bodyDur + 1), '-i', b.file)
  for (const c of caps) args.push('-loop', '1', '-framerate', '30000/1001', '-t', String(bodyDur + 1), '-i', c.file)
  const f = []
  // 録画の画面を縮めて帯の下に置く（帯は画面に重ねない。左右のすき間は帯と同じ色）
  f.push(
    `[0:v]scale=${SCREEN.w}:${SCREEN.h}:flags=lanczos:in_range=full:out_range=tv,setsar=1,` +
      `pad=${W}:${H}:${SCREEN.x}:${SCREEN.y}:color=0x0f2a44,format=yuv420p[a0]`,
  )
  bands.forEach((b, k) => {
    f.push(`[a${k}][${1 + k}:v]overlay=x=0:y=0:shortest=1:enable='between(t,${b.start.toFixed(3)},${b.end.toFixed(3)})'[a${k + 1}]`)
  })
  f.push(`[a${bands.length}]null[b0]`)
  const nb = 1 + bands.length
  caps.forEach((c, k) => {
    const fadeIn = Math.min(0.2, (c.end - c.start) / 4)
    f.push(
      `[${nb + k}:v]format=rgba,fade=t=in:st=${c.start.toFixed(3)}:d=${fadeIn.toFixed(2)}:alpha=1[c${k}]`,
      `[b${k}][c${k}]overlay=x=${c.x}:y=${c.y}:shortest=1:enable='between(t,${c.start.toFixed(3)},${c.end.toFixed(3)})'[b${k + 1}]`,
    )
  })
  f.push(`[b${caps.length}]fps=30000/1001,setparams=range=tv,format=yuv420p,setsar=1[v]`)
  args.push('-filter_complex', f.join(';'), '-map', '[v]', ...ENC, tmp('body'))

  const p = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] })
  let err = ''
  p.stderr.on('data', (d) => (err += d.toString()))
  const done = new Promise((resolve, reject) => {
    p.on('error', reject)
    p.on('close', (code) => resolve(code ?? 1))
  })
  let cacheIdx = -1
  let cache
  for (const i of pick) {
    if (i !== cacheIdx) {
      cache = readFileSync(frames[i].file)
      cacheIdx = i
    }
    if (!p.stdin.write(cache)) await new Promise((r) => p.stdin.once('drain', r))
  }
  p.stdin.end()
  const code = await done
  if (code !== 0) throw new Error(`ffmpeg で書き出せませんでした（本編）: ${err.slice(0, 800)}`)

  // 2) 章カード（最初・ポイント）
  const card = (img, sec, fade, out) =>
    ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', ...LOW, '-loop', '1', '-framerate', '30000/1001', '-t', String(sec), '-i', img,
      '-vf', `scale=${W}:${H},setsar=1,format=yuv420p,${fade},setparams=range=tv`, ...ENC, out], 'カード')
  card(cards.intro, INTRO, 'fade=t=in:st=0:d=0.3', tmp('intro'))
  card(cards.points, POINTS, `fade=t=out:st=${(POINTS - 0.3).toFixed(3)}:d=0.3`, tmp('points'))

  // 3) ナレーション：最初のカード → 小見出しごと（小見出しの始まりから）→ ポイントのカード。次の小見出しに重ならないか確かめる
  const items = []
  const narration = []
  if (narr?.intro) items.push({ file: narr.intro.file, at: LEAD, label: '最初のカード', dur: narr.intro.duration })
  secs.forEach((sc, k) => {
    const n = narr?.sections[k]
    if (!n) return
    const at = INTRO + (k === 0 ? 0 : sc.body) + LEAD
    const limit = k + 1 < secs.length ? INTRO + secs[k + 1].body : INTRO + bodyDur
    items.push({ file: n.file, at, label: `小見出し ${sc.no}`, dur: n.duration })
    narration.push({ section: sc.no, start: Math.round(at * 100) / 100, end: Math.round((at + n.duration) * 100) / 100, next: Math.round(limit * 100) / 100 })
    if (at + n.duration > limit + 0.05) throw new Error(`ナレーションが次の小見出しに重なります（${sc.no}：${(at + n.duration - limit).toFixed(2)} 秒）。録画し直してください`)
  })
  if (narr?.points) items.push({ file: narr.points.file, at: INTRO + bodyDur + LEAD, label: 'ポイントのカード', dur: narr.points.duration })
  const wav = path.join(workDir, 'narration.wav')
  mixTimeline(items, total, wav)

  // 4) つなぐ（映像は再エンコードしない）＋ナレーション → 音量を研修動画と同じに（-15 LUFS）
  const list = path.join(workDir, 'parts.txt')
  writeFileSync(list, ['intro', 'body', 'points'].map((n) => `file '${tmp(n).replace(/\\/g, '/')}'`).join('\n') + '\n')
  const raw = path.join(workDir, 'raw.mp4')
  ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-threads', '2', '-f', 'concat', '-safe', '0', '-i', list, '-i', wav,
    '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-bsf:v', 'h264_metadata=video_full_range_flag=0', '-color_range', 'tv',
    '-af', 'aresample=48000,pan=stereo|c0=c0|c1=c0', '-c:a', 'pcm_s16le', '-shortest', '-f', 'mov', raw], '結合')
  for (const n of ['intro', 'body', 'points']) rmSync(tmp(n), { force: true })
  const loud = normalizeLoudness(raw, outFile + '.loud.mp4', `manual-${script.id}`)
  ffmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-i', outFile + '.loud.mp4', '-c', 'copy', '-movflags', '+faststart', outFile], '仕上げ')
  rmSync(outFile + '.loud.mp4', { force: true })
  rmSync(raw, { force: true })
  return {
    body_sec: Math.round(bodyDur * 100) / 100,
    total_sec: Math.round(probeDuration(outFile) * 100) / 100,
    captions: caps.map(({ file, ...c }) => c),
    sections: secs.map(({ body, ...sc }) => sc),
    cards: cardSec,
    narration,
    loudness: { lufs: loud.after_lufs, true_peak: loud.after_true_peak, retries: loud.retries },
    keep,
    input_frames_used: new Set(pick).size,
    output_frames: pick.length,
  }
}

function ffmpeg(args, what) {
  try {
    execFileSync('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] })
  } catch (e) {
    throw new Error(`ffmpeg で書き出せませんでした（${what}）: ${String(e.stderr ?? e).slice(0, 800)}`)
  }
}

export function probeDuration(file) {
  const s = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file])
  return Number(String(s).trim())
}
