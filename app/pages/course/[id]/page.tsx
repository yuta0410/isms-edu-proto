import { redirect } from "next/navigation";

/** 旧：受講画面。教材は配信ごとに /learn/courses/[配信ID] で開く（T06） */
export default function OldCoursePage() {
  redirect("/learn");
}
