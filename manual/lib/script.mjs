// 台本（scripts/chNN.yaml）の読み込みと検査。
// 元: Instagram自動投稿エージェント engine/src/video/recorder.ts の RecordingScriptSchema・recordingScriptIssues
// （TypeBox の型の代わりに、ここで使う項目だけを手で確かめる）
// 情報セキュリティ教育ツール用に足したもの：narration（小見出しごとのナレーション）・intro_narration・points_narration・login（録画の前に
// ログインしておく人）・confirm: ok（その手順で出る確認のダイアログだけ OK を押す）・wait_for（表示を待つ）・type の secret（パスワード）
import { readFileSync } from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import { SCRIPTS } from './paths.mjs'

export const CAPTION_MAX_CHARS = 40
export const CAPTION_MAX_LINES = 2
const ACTIONS = [
  'goto', 'wait', 'click', 'hover', 'drag', 'wheel', 'type', 'select', 'press', 'upload',
  'scroll_to', 'scroll', 'still', 'eval_view', 'wait_for', 'answer_quiz',
]
const CAPTION_KEYS = ['caption', 'caption_mode', 'caption_pos', 'caption_align', 'caption_clear', 'note', 'cut', 'section', 'narration', 'confirm', 'setup']
/** 録画の前にログインしておく人（none：ログインしない） */
export const LOGINS = ['oem', 'admin', 'none']
/** 小見出し（上の帯の右・目次・MP4 の章情報）。1 章に 3〜6 個、1 個 20 字まで */
export const SECTIONS_MIN = 3
export const SECTIONS_MAX = 6
export const SECTION_MAX_CHARS = 20

/** 文字数（全角・半角とも 1 文字） */
const len = (s) => [...s].length

export function captionIssues(text, where) {
  const out = []
  const lines = String(text).split('\n')
  if (lines.length > CAPTION_MAX_LINES) out.push(`${where}: テロップが ${lines.length} 行（${CAPTION_MAX_LINES} 行まで）`)
  for (const l of lines)
    if (len(l) > CAPTION_MAX_CHARS) out.push(`${where}: テロップの 1 行が ${len(l)} 字（${CAPTION_MAX_CHARS} 字まで）「${l}」`)
  return out
}

export function scriptIssues(s) {
  const out = []
  for (const k of ['chapter', 'title', 'summary', 'part', 'intro_narration', 'points_narration']) if (!s[k]) out.push(`${k} がありません`)
  if (!LOGINS.includes(s.login ?? 'none')) out.push(`login は ${LOGINS.join('・')}`)
  if (!Array.isArray(s.points) || s.points.length < 2 || s.points.length > 3)
    out.push('points（この章のポイント）は 2〜3 行')
  for (const [i, p] of (s.points ?? []).entries()) out.push(...captionIssues(p, `points[${i}]`))
  if (!Array.isArray(s.steps) || !s.steps.length) out.push('steps がありません')
  // 小見出し: 手順の section（その手順から次の section の手前まで）
  const secs = (s.steps ?? []).flatMap((st, i) => (st.section !== undefined ? [{ title: String(st.section), step: i }] : []))
  if (secs.length < SECTIONS_MIN || secs.length > SECTIONS_MAX)
    out.push(`小見出し（section）は ${SECTIONS_MIN}〜${SECTIONS_MAX} 個（今は ${secs.length} 個）`)
  for (const sc of secs)
    if (!sc.title.trim() || len(sc.title) > SECTION_MAX_CHARS || sc.title.includes('\n'))
      out.push(`steps[${sc.step}]: 小見出しは 1 行 ${SECTION_MAX_CHARS} 字まで「${sc.title}」`)
  for (const sc of secs) if (!s.steps[sc.step].narration) out.push(`steps[${sc.step}]: 小見出し「${sc.title}」にナレーション（narration）がありません`)
  for (const [i, st] of (s.steps ?? []).entries())
    if (st.narration && st.section === undefined) out.push(`steps[${i}]: ナレーションは小見出し（section）の手順に付ける`)
  const firstCap = (s.steps ?? []).findIndex((st) => st.caption !== undefined)
  if (secs.length && firstCap >= 0 && secs[0].step > firstCap) out.push('最初の小見出しは、最初のテロップの手順か、それより前に付ける')
  for (const [i, st] of (s.steps ?? []).entries()) {
    const where = `steps[${i}]`
    const acts = Object.keys(st).filter((k) => ACTIONS.includes(k))
    const unknown = Object.keys(st).filter((k) => !ACTIONS.includes(k) && !CAPTION_KEYS.includes(k))
    if (unknown.length) out.push(`${where}: 知らない項目 ${unknown.join(', ')}`)
    if (acts.length !== 1) out.push(`${where}: 操作はちょうど 1 つ（${acts.join(', ') || 'なし'}）`)
    if (st.caption !== undefined) out.push(...captionIssues(st.caption, where))
    if (st.caption_mode && !['next', 'step'].includes(st.caption_mode)) out.push(`${where}: caption_mode は next か step`)
    if (st.caption_pos && !['bottom', 'top'].includes(st.caption_pos)) out.push(`${where}: caption_pos は bottom か top`)
    if (st.caption_align && !['center', 'left', 'right', 'view', 'beside'].includes(st.caption_align))
      out.push(`${where}: caption_align は center・left・right・view・beside`)
    if (st.goto && !/^(\/|\{(link|invite|mail):?[^}]*\})/.test(st.goto)) out.push(`${where}: goto は録画する画面の中のパス（/ で始める）か {link:名前}・{invite}・{mail:件名の一部}`)
    if (st.confirm !== undefined && (st.confirm !== 'ok' || !st.click)) out.push(`${where}: confirm は click の手順に「confirm: ok」と書く`)
    if (st.type && (st.type.text === undefined) === (st.type.secret === undefined)) out.push(`${where}: type には text か secret のどちらか`)
    if (st.drag && !(st.drag.by && (st.drag.from || st.drag.at))) out.push(`${where}: drag には from（座標か選択子）と by が要る`)
    if (st.wheel && typeof st.wheel.dy !== 'number') out.push(`${where}: wheel には dy が要る`)
    if (st.still && !(st.still.title || st.still.image)) out.push(`${where}: still には title か image が要る`)
  }
  return out
}

export function loadScript(id) {
  const file = path.join(SCRIPTS, `${id}.yaml`)
  const s = YAML.parse(readFileSync(file, 'utf8'))
  s.id = id
  // scale: 文字の小さい画面（ホーム・見積など）を大きく見せる。1.5 なら 1280×720 の画面を 1920×1080 で撮る
  s.scale ??= 1
  s.viewport ??= { width: Math.round(1920 / s.scale), height: Math.round(1080 / s.scale) }
  const issues = scriptIssues(s)
  if (issues.length) throw new Error(`台本 ${id}.yaml の誤り:\n- ${issues.join('\n- ')}`)
  s.sections = s.steps.flatMap((st, i) => (st.section !== undefined ? [{ title: String(st.section), step: i }] : []))
  return s
}
