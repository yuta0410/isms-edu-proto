/** 表の左端の列を固定する（横に流れても行が何か分かる）。背景は行のホバーと同じ色を不透明で塗る（行は group を付ける） */
const STICKY_BASE =
  "sticky left-0 z-10 min-w-40 max-w-56 whitespace-normal shadow-[inset_-1px_0_0_var(--color-border)]";
export const STICKY_HEAD = `${STICKY_BASE} bg-card`;
export const STICKY_CELL = `${STICKY_BASE} bg-card group-hover:bg-[color-mix(in_oklab,var(--color-muted)_50%,var(--color-card))]`;
