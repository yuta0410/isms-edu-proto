import { Composition } from "remotion";
import { Lesson, calculateLessonMetadata, type LessonProps } from "./compositions/Lesson.tsx";
import { loadVideoFonts } from "./fonts.ts";

// 書き出しと Studio では Noto Sans JP を Google Fonts から読み込む（これまでと同じ文字）
loadVideoFonts();

// 研修動画（16:9・formats/training.json）。長さ・大きさは public/lessons/<lessonId>/timeline.json から決まる
export const RemotionRoot: React.FC = () => (
  <Composition
    id="Lesson"
    component={Lesson}
    durationInFrames={30 * 180}
    fps={30}
    width={1920}
    height={1080}
    defaultProps={{ lessonId: "password-mfa--d", timeline: null } satisfies LessonProps}
    calculateMetadata={calculateLessonMetadata}
  />
);
