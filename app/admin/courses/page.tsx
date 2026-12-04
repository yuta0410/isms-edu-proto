import { CoursesView } from "@/components/admin/courses-view";
import { requireDalContext } from "@/lib/dal/context";
import { listCourses } from "@/lib/dal/courses";

export default async function CoursesPage() {
  const ctx = await requireDalContext();
  return <CoursesView courses={await listCourses(ctx)} />;
}
