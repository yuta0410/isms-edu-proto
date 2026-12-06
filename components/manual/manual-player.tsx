"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PlayCircle } from "lucide-react";

import type { ManualChapter } from "@/lib/manual/server";
import { cn } from "@/lib/utils";

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/**
 * 操作マニュアルの目次とプレイヤー（manual/out/index.html と同じ構成：部ごとの章の一覧・章の動画・小見出しへの移動）。
 * 見せる章と動画の URL はサーバーが決めて渡す（ここでは絞り込まない）。章を選ぶと ?ch= を変えてサーバーで確かめ直す。
 * URL の期限が切れて読めなくなったら、サーバーから取り直して同じ位置から続ける。
 */
export function ManualPlayer({
  chapters,
  selected,
  url,
  credit,
  basePath,
}: {
  chapters: ManualChapter[];
  selected: ManualChapter;
  url: string | null;
  credit: string;
  basePath: string;
}) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const resumeAt = useRef<number | null>(null);
  const parts = [...new Set(chapters.map((c) => c.part))];

  // 取り直した URL で読み込み直したら、止まった位置から続ける
  useEffect(() => {
    const v = videoRef.current;
    if (!v || resumeAt.current === null) return;
    const t = resumeAt.current;
    const onMeta = () => {
      v.currentTime = t;
      resumeAt.current = null;
    };
    v.addEventListener("loadedmetadata", onMeta, { once: true });
    return () => v.removeEventListener("loadedmetadata", onMeta);
  }, [url]);

  function seek(t: number) {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = t;
    void v.play().catch(() => undefined);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
      <nav aria-label="章の一覧" className="flex flex-col gap-4">
        {parts.map((part) => (
          <section key={part} className="flex flex-col gap-1">
            <h2 className="px-2 text-xs font-semibold text-muted-foreground">{part}</h2>
            <ol className="flex flex-col gap-1">
              {chapters
                .filter((c) => c.part === part)
                .map((c) => {
                  const active = c.id === selected.id;
                  return (
                    <li key={c.id}>
                      <Link
                        href={`${basePath}?ch=${c.id}`}
                        scroll={false}
                        aria-current={active ? "page" : undefined}
                        data-testid={`manual-${c.id}`}
                        className={cn(
                          "flex items-start gap-2 rounded-md px-2 py-2 text-sm transition-colors",
                          active ? "bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        <PlayCircle className={cn("mt-0.5 size-4 shrink-0", active && "text-primary")} />
                        <span className="flex-1">
                          {c.label} {c.title}
                        </span>
                        <span className="shrink-0 text-xs tabular-nums">{mmss(c.seconds)}</span>
                      </Link>
                    </li>
                  );
                })}
            </ol>
          </section>
        ))}
      </nav>

      <section aria-label={`${selected.label} ${selected.title}`} className="flex min-w-0 flex-col gap-4">
        <div>
          <p className="text-xs text-muted-foreground">{selected.part}</p>
          <h2 className="font-heading text-lg font-semibold">
            {selected.label} {selected.title}
            <span className="ml-2 text-sm font-normal text-muted-foreground tabular-nums">{mmss(selected.seconds)}</span>
          </h2>
        </div>
        {url ? (
          <video
            key={selected.id}
            ref={videoRef}
            src={url}
            controls
            preload="metadata"
            playsInline
            className="aspect-video w-full rounded-lg border bg-black"
            data-testid="manual-video"
            onError={() => {
              // 期限切れなどで読めないときは、サーバーで確かめ直して URL を取り直す
              const v = videoRef.current;
              if (v && resumeAt.current === null) {
                resumeAt.current = v.currentTime;
                router.refresh();
              }
            }}
          />
        ) : (
          <p className="rounded-lg border border-dashed px-4 py-12 text-center text-sm text-muted-foreground">
            動画の保存先が設定されていないため、再生できません（運営に連絡してください）。
          </p>
        )}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground" data-testid="manual-credit">
          <span>ナレーション：{credit}</span>
          <span>画面はサンプルデータです</span>
        </div>
        {selected.sections.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-semibold">この章の内容</h3>
            <ol className="flex flex-col divide-y border-y">
              {selected.sections.map((s) => (
                <li key={s.no}>
                  <button
                    type="button"
                    onClick={() => seek(s.t)}
                    className="flex w-full items-center gap-4 px-2 py-2 text-left text-sm hover:bg-muted"
                  >
                    <span className="w-10 shrink-0 text-xs text-muted-foreground tabular-nums">{mmss(s.t)}</span>
                    <span className="w-10 shrink-0 text-xs text-muted-foreground">{s.no}</span>
                    <span>{s.title}</span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>
    </div>
  );
}
