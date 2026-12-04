// 型だけの確認：本線の lib/types.ts の Course を、そのまま部品に渡せること（npx tsc -p . で確かめる。実行はしない）
// 本線の型が変わって渡せなくなったら、ここで型エラーになる
import type { Course } from "../../../../lib/types.ts";
import type { LessonPreviewProps } from "../LessonPreview.tsx";

export const courseCompat = (c: Course): LessonPreviewProps["course"] => c;
