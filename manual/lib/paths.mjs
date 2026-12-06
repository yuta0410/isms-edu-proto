// マニュアル動画の場所（manual/ の中だけで完結する）
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const MANUAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const ROOT = path.resolve(MANUAL, '..')
/** 録画の生データ・録画用のビルド・ローカルのデータ（Git 管理外） */
export const WORK = path.join(MANUAL, '.work')
/** 書き出した動画・コンタクトシート・目次（Git 管理外） */
export const OUT = path.join(MANUAL, 'out')
export const SCRIPTS = path.join(MANUAL, 'scripts')
export const ASSETS = path.join(MANUAL, 'assets')
export const FPS = 30000 / 1001
export const STEP_MS = 1000 / FPS
