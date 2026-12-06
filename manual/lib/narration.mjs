// ナレーション（研修動画 video/ の仕組みをそのまま使う）。
// - 声：video/data/voice.json（No.7 アナウンス）。予備の声に替えるときは環境変数 VOICE_CONFIG_JSON で上書きする
//   例：VOICE_CONFIG_JSON={"speaker_name":"冥鳴ひまり","style_name":"ノーマル","credit":"VOICEVOX:冥鳴ひまり"}
// - 読み替え：video/data/reading-dict.json（字幕の文は変えない）
// - 音量：video/pipeline/loudness.ts（研修動画と同じ -15 LUFS・ピーク -1.2 dBTP 以下）
// - クレジット：研修動画と同じ書き方「ナレーション　VOICEVOX:No.7」を、章の最後のカード（ポイント）に出す
// 合成した声は .work/tts/ に、声の設定と文で決まる名前で残す（同じ文は作り直さない）
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createProvider, readVoiceConfig } from '../../video/pipeline/tts/index.ts'
import { applyReadings } from '../../video/pipeline/reading.ts'
import { normalizeLoudness } from '../../video/pipeline/loudness.ts'
import { WORK } from './paths.mjs'

export const SAMPLE_RATE = 24000
/** ナレーションの前後の間（秒） */
export const LEAD = 0.35
export const TAIL = 0.6

export const voiceCredit = () => {
  const c = readVoiceConfig().credit
  return c ? `ナレーション　${c}` : null
}

let provider = null
/** WAV（PCM 16bit）の中身：{ rate, channels, samples: Int16Array } */
export function readWav(buf) {
  let off = 12
  let rate = 0
  let channels = 1
  while (off < buf.length - 8) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(off + 10)
      rate = buf.readUInt32LE(off + 12)
      if (buf.readUInt16LE(off + 22) !== 16) throw new Error('16bit の WAV だけ扱えます')
    }
    if (id === 'data') {
      const pcm = buf.subarray(off + 8, off + 8 + size)
      return { rate, channels, samples: new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length)) }
    }
    off += 8 + size + (size % 2)
  }
  throw new Error('WAV の data がありません')
}

async function synth(text) {
  const cfg = readVoiceConfig()
  const spoken = applyReadings(text)
  const key = createHash('sha256').update(JSON.stringify([cfg, spoken])).digest('hex').slice(0, 24)
  const dir = path.join(WORK, 'tts')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${key}.wav`)
  if (!existsSync(file)) {
    if (!provider) {
      provider = createProvider(cfg)
      await provider.ready()
    }
    const r = await provider.synthesize(spoken)
    writeFileSync(file, r.wav)
  }
  const w = readWav(readFileSync(file))
  if (w.rate !== SAMPLE_RATE || w.channels !== 1) throw new Error(`ナレーションの形式が想定と違います（${w.rate}Hz・${w.channels}ch）`)
  return { file, duration: w.samples.length / w.rate }
}

/** 章のナレーション（最初のカード・小見出しごと・ポイントのカード）を作り、長さを返す */
export async function narrateChapter(script) {
  const intro = script.intro_narration ? await synth(script.intro_narration) : null
  const sections = []
  for (const sec of script.sections) {
    const t = script.steps[sec.step].narration
    sections.push(t ? await synth(t) : null)
  }
  const points = script.points_narration ? await synth(script.points_narration) : null
  return { intro, sections, points, credit: voiceCredit() }
}

/** 置く時刻（秒）とナレーションから、章全体の音声（WAV・モノラル）を作る */
export function mixTimeline(items, totalSec, outFile) {
  const n = Math.ceil(totalSec * SAMPLE_RATE)
  const pcm = new Int16Array(n)
  for (const it of items) {
    const w = readWav(readFileSync(it.file))
    const at = Math.round(it.at * SAMPLE_RATE)
    if (at + w.samples.length > n) throw new Error(`ナレーションが動画の終わりを超えます（${it.label}）`)
    pcm.set(w.samples, at)
  }
  const data = Buffer.from(pcm.buffer)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(SAMPLE_RATE, 24)
  h.writeUInt32LE(SAMPLE_RATE * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(data.length, 40)
  writeFileSync(outFile, Buffer.concat([h, data]))
}

export { normalizeLoudness }
