// 本線の画面に組み込む部品の入り口（docs/integration-guide.md）
// 受講画面で MP4 だけを使うなら "video/src/player/mp4.ts" から読む（Remotion を読み込まないので軽い）
export { LessonPreview, type LessonPreviewProps } from "./LessonPreview.tsx";
export {
  LessonPlayer,
  type LessonPlayerProps,
  type LessonSource,
  type PlayerSource,
} from "./LessonPlayer.tsx";
export * from "./mp4.ts";
export { buildPreviewTimeline, type CourseInput, type PolicyInput } from "./lessonData.ts";
