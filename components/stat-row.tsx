import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export type StatItem = {
  label: string;
  value: ReactNode;
  /** 値の横に小さく出す補足（例：3/5 件） */
  sub?: ReactNode;
  /** 右端に置く操作（例：リマインドボタン） */
  action?: ReactNode;
  /** 状態を表すときだけ色を付ける */
  tone?: "warning" | "destructive" | "success";
};

const TONE = {
  warning: "text-warning",
  destructive: "text-destructive",
  success: "text-success",
} as const;

const COLS: Record<number, string> = {
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-3",
  4: "sm:grid-cols-4",
};

/** KPI の横並び。カードを並べず、区切り線だけで区切る（T20） */
export function StatRow({ items, className }: { items: StatItem[]; className?: string }) {
  return (
    <dl
      className={cn(
        "mb-6 grid grid-cols-1 divide-y border-y sm:divide-x sm:divide-y-0",
        COLS[items.length],
        className
      )}
    >
      {items.map((it) => (
        <div
          key={it.label}
          className="flex items-end justify-between gap-2 py-4 sm:px-6 sm:first:pl-0"
        >
          <div>
            <dt className="text-xs text-muted-foreground">{it.label}</dt>
            <dd
              className={cn(
                "mt-1 flex items-baseline gap-2 text-2xl font-semibold tabular-nums",
                it.tone && TONE[it.tone]
              )}
            >
              {it.value}
              {it.sub && (
                <span className="text-xs font-normal text-muted-foreground">
                  {it.sub}
                </span>
              )}
            </dd>
          </div>
          {it.action}
        </div>
      ))}
    </dl>
  );
}
