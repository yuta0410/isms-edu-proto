// 視聴の記録（画面に依存しない計算だけ）。@remotion/player でも MP4（<video>）でも同じものを使う
// - まだ見ていない位置への早送りを禁止する：「ここまで続けて見た位置（furthest）」より先へは移動させない
// - 視聴済みの範囲：通常の再生で進んだ区間だけを足していく（シークで飛んだ区間は入らない）
// - チャプターの「視聴済み」：その範囲の 95% 以上を見たら視聴済み（最後の数秒の取りこぼしを許す）

/** 視聴済みの区間（秒）。重なりのない昇順に保つ */
export type WatchRange = [start: number, end: number];

export type WatchChapter = { index: number; title: string; start: number; end: number };

export type WatchState = {
  /** 視聴済みの区間 */
  ranges: WatchRange[];
  /** 先頭から続けて見終わった位置（秒）。ここまでは自由に戻ったり進んだりできる */
  furthest: number;
};

/** 通常の再生とみなす1回の進み幅（秒）。これより大きい前進はシーク扱い */
export const MAX_PLAY_STEP = 1.5;
/** 早送り禁止の許容幅（秒）。furthest からこの幅までの前進は許す（操作の誤差） */
export const SEEK_TOLERANCE = 1;
/** チャプターを視聴済みとみなす割合 */
export const CHAPTER_DONE_RATIO = 0.95;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export const emptyWatch = (): WatchState => ({ ranges: [], furthest: 0 });

/** 区間を足して、重なり・隣接（0.25秒以内）をまとめる */
export const addRange = (ranges: WatchRange[], add: WatchRange): WatchRange[] => {
  const [a, b] = add[0] <= add[1] ? add : [add[1], add[0]];
  if (b - a <= 0) return ranges;
  const all = [...ranges, [a, b] as WatchRange].sort((x, y) => x[0] - y[0]);
  const out: WatchRange[] = [];
  for (const [s, e] of all) {
    const last = out.at(-1);
    if (last && s <= last[1] + 0.25) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out.map(([s, e]) => [r3(s), r3(e)]);
};

/** 先頭から途切れずにつながっている位置（= furthest の候補） */
const contiguousEnd = (ranges: WatchRange[]) => {
  let end = 0;
  for (const [s, e] of ranges) {
    if (s > end + 0.25) break;
    end = Math.max(end, e);
  }
  return end;
};

/**
 * 再生位置が prev → next に動いたときの記録の更新
 * - 通常の再生（0 < 進み幅 ≤ MAX_PLAY_STEP）なら、その区間を視聴済みに足す
 * - 巻き戻し・シークは視聴済みに足さない
 */
export const advance = (state: WatchState, prev: number, next: number): WatchState => {
  const step = next - prev;
  if (!(step > 0 && step <= MAX_PLAY_STEP)) return state;
  const ranges = addRange(state.ranges, [prev, next]);
  return { ranges, furthest: r3(Math.max(state.furthest, contiguousEnd(ranges))) };
};

/** 移動してよい位置に直す。furthest（＋許容幅）より先なら furthest に戻す */
export const clampSeek = (state: WatchState, target: number) =>
  target > state.furthest + SEEK_TOLERANCE
    ? { allowed: false, to: state.furthest }
    : { allowed: true, to: target };

/** 区間 [a, b] のうち視聴済みの長さ */
const coveredLength = (ranges: WatchRange[], a: number, b: number) =>
  ranges.reduce((sum, [s, e]) => sum + Math.max(0, Math.min(b, e) - Math.max(a, s)), 0);

export type ChapterProgress = WatchChapter & { ratio: number; done: boolean };

export const chapterProgress = (state: WatchState, chapters: WatchChapter[]): ChapterProgress[] =>
  chapters.map((c) => {
    const len = Math.max(0.001, c.end - c.start);
    const ratio = Math.min(1, coveredLength(state.ranges, c.start, c.end) / len);
    return { ...c, ratio: r3(ratio), done: ratio >= CHAPTER_DONE_RATIO };
  });

/** すべてのチャプターを視聴済みにしたか（= 確認テストに進めるか） */
export const isComplete = (state: WatchState, chapters: WatchChapter[]) =>
  chapters.length > 0 && chapterProgress(state, chapters).every((c) => c.done);

/** DB に保存した記録から再開する（壊れた値は捨てる） */
export const restoreWatch = (saved: { ranges?: unknown } | null | undefined): WatchState => {
  let ranges: WatchRange[] = [];
  if (Array.isArray(saved?.ranges))
    for (const r of saved.ranges)
      if (Array.isArray(r) && r.length === 2 && r.every((n) => Number.isFinite(n) && n >= 0))
        ranges = addRange(ranges, [Number(r[0]), Number(r[1])]);
  return { ranges, furthest: r3(contiguousEnd(ranges)) };
};
