// 視聴の記録の計算の確認：node --test src/player/__tests__/watch.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  advance,
  chapterProgress,
  clampSeek,
  emptyWatch,
  isComplete,
  restoreWatch,
} from "../watch.ts";

const chapters = [
  { index: 0, title: "はじめに", start: 0, end: 10 },
  { index: 1, title: "本編", start: 10, end: 30 },
];
const play = (s = emptyWatch(), from = 0, to = 10, step = 0.25) => {
  for (let t = from; t < to - 1e-9; t += step) s = advance(s, t, Math.min(to, t + step));
  return s;
};

test("通常の再生で視聴済みの範囲と furthest が伸びる", () => {
  const s = play(emptyWatch(), 0, 12);
  assert.deepEqual(s.ranges, [[0, 12]]);
  assert.equal(s.furthest, 12);
});

test("まだ見ていない位置への移動は furthest に戻す（許容 1 秒）", () => {
  const s = play(emptyWatch(), 0, 12);
  assert.deepEqual(clampSeek(s, 20), { allowed: false, to: 12 });
  assert.equal(clampSeek(s, 12.8).allowed, true);
  assert.equal(clampSeek(s, 3).allowed, true);
});

test("大きく飛んだ前進（シーク）は視聴済みに入らない", () => {
  const s = advance(play(emptyWatch(), 0, 5), 5, 25);
  assert.deepEqual(s.ranges, [[0, 5]]);
  assert.equal(s.furthest, 5);
});

test("チャプターは 95% 以上見たら視聴済み、全部見たら完了", () => {
  let s = play(emptyWatch(), 0, 9.6);
  assert.deepEqual(
    chapterProgress(s, chapters).map((c) => c.done),
    [true, false],
  );
  assert.equal(isComplete(s, chapters), false);
  s = play(s, 9.6, 30);
  assert.equal(isComplete(s, chapters), true);
});

test("巻き戻して見直しても範囲は重ならない", () => {
  let s = play(emptyWatch(), 0, 20);
  s = play(s, 5, 15);
  assert.deepEqual(s.ranges, [[0, 20]]);
});

test("保存した記録から再開できる（壊れた値は捨てる）", () => {
  const s = restoreWatch({
    ranges: [
      [0, 8],
      [8.1, 15],
      [40, 50],
      ["x", 2],
      [-1, 3],
    ],
  });
  assert.deepEqual(s.ranges, [
    [0, 15],
    [40, 50],
  ]);
  assert.equal(s.furthest, 15);
  assert.deepEqual(restoreWatch(null), emptyWatch());
});
