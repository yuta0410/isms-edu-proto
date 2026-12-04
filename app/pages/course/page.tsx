import { redirect } from "next/navigation";

/** 旧：受講ポータル（?corp= で会社を決めていた）。受講者の画面は /learn に移した（T06） */
export default function OldCoursePortal() {
  redirect("/learn");
}
