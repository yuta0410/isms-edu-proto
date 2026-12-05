import { notFound } from "next/navigation";

import { CoursePlayer } from "@/components/learn/course-player";
import { getMyCourse } from "@/lib/dal/learner";
import { requireLearner } from "@/lib/learner/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 受講画面。本人が対象の配信だけ開ける（他人・他社の配信 ID では「見つかりません」） */
export default async function LearnCoursePage({ params }: { params: Promise<{ deliveryId: string }> }) {
  const { deliveryId } = await params;
  const ctx = await requireLearner();
  if (!UUID.test(deliveryId)) notFound();
  const found = await getMyCourse(ctx, deliveryId);
  if (!found || found.course.slides.length === 0) notFound();
  return (
    <CoursePlayer
      course={found.course}
      deliveryId={deliveryId}
      progress={found.progress}
      learnerName={ctx.name}
      issuerName={ctx.tenantName}
      homeHref="/learn"
      video={found.video}
    />
  );
}
