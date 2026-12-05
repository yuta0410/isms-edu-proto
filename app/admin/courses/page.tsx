import { CoursesView } from "@/components/admin/courses-view";
import { requireDalContext } from "@/lib/dal/context";
import { listCourses } from "@/lib/dal/courses";
import { listVideoVersionIds } from "@/lib/dal/videos";

// ?deliver=<教材の slug>：ホームの「おすすめ教材を配信」から来たとき、その教材の配信設定を開く（T16）
export default async function CoursesPage({
  searchParams,
}: {
  searchParams: Promise<{ deliver?: string | string[] }>;
}) {
  const ctx = await requireDalContext();
  const { deliver } = await searchParams;
  const [courses, videoVersionIds] = await Promise.all([listCourses(ctx), listVideoVersionIds(ctx)]);
  return (
    <CoursesView
      courses={courses}
      videoVersionIds={videoVersionIds}
      initialDeliver={typeof deliver === "string" ? deliver : null}
    />
  );
}
