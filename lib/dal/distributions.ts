/**
 * 配信と進捗。配信の一覧と、配信ごとの対象人数・完了人数。
 * 人数は会社の管理者なら受講記録から、OEM なら集計関数から（lib/dal/enrollments.ts）。
 * 対象グループは会社の中の情報のため、OEM には見えない（"—" と表示）。
 */
import "server-only";

import { sql } from "drizzle-orm";

import { withDbContext } from "@/lib/db";
import type { DistributionRecord, NotifyChannel } from "@/lib/types";

import { formatJst } from "@/lib/format-jst";

import type { DalContext } from "./context";
import { listDeliverySummaries } from "./enrollments";

export async function listDistributions(ctx: DalContext): Promise<DistributionRecord[]> {
  const summaries = new Map((await listDeliverySummaries(ctx)).map((s) => [s.delivery_id, s]));
  const { rows } = await withDbContext(ctx.db, (tx) =>
    tx.execute<{
      id: string;
      distributed_at: Date;
      auto_remind: boolean;
      channels: string[];
      groups: string[] | null;
      learning_mode: "slides" | "video";
      has_video: boolean;
    }>(sql`
      select d.id, d.distributed_at, d.auto_remind, d.channels, d.learning_mode,
             exists (select 1 from public.course_videos v
                      where v.course_version_id = d.course_version_id
                        and (v.tenant_id = d.tenant_id or v.tenant_id is null)) as has_video,
             (select array_agg(g.name order by g.name)
                from public.delivery_targets t join public.groups g on g.id = t.group_id
               where t.delivery_id = d.id) as groups
        from public.deliveries d
       where d.status in ('scheduled', 'active', 'closed')
       order by d.distributed_at desc`),
  );
  return rows.flatMap((r) => {
    const s = summaries.get(r.id);
    if (!s) return [];
    return [
      {
        id: r.id,
        course_id: s.course_id,
        course_title: s.title,
        corp: s.corp,
        corp_name: s.corp_name,
        group: r.groups?.join("・") || "—",
        distributed_at: formatJst(new Date(r.distributed_at)) ?? "",
        due_on: s.due_on,
        auto_remind: r.auto_remind,
        total_count: s.total,
        completed_count: s.completed,
        channels: r.channels.filter((c): c is NotifyChannel => c === "line" || c === "slack"),
        learning_mode: r.learning_mode,
        has_video: r.has_video,
      },
    ];
  });
}
