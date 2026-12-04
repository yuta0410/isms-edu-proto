import { CoursesView } from "@/components/admin/courses-view";
import { requireDalContext } from "@/lib/dal/context";
import { listCourses } from "@/lib/dal/courses";

// ?deliver=<教材の slug>：ホームの「おすすめ教材を配信」から来たとき、その教材の配信設定を開く（T16）
export default async function CoursesPage({
  searchParams,
}: {
  searchParams: Promise<{ deliver?: string | string[] }>;
}) {
  const ctx = await requireDalContext();
  const { deliver } = await searchParams;
  return (
    <CoursesView
      courses={await listCourses(ctx)}
      initialDeliver={typeof deliver === "string" ? deliver : null}
    />
  );
}
