"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { getVersionAction, getVersionVideosAction } from "@/app/admin/courses/actions";
import { LessonVideoPreview } from "@/components/admin/lesson-video-preview";
import { RenderPanel } from "@/components/admin/render-panel";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { VideoSources } from "@/components/video-sources";
import type { VersionInfo } from "@/lib/dal/courses";
import type { VideoInfo } from "@/lib/dal/videos";
import { deckSourceList } from "@/lib/sources";
import { keepSourceFresh } from "@/video/src/player/mp4";

const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/**
 * 教材の動画の確認（V06・V08）。
 * - 書き出した動画：R2 に置いた MP4（受講者が見るもの）。クレジットも表示する。「動画にする」で書き出しを依頼できる
 * - 新しい版が承認された教材の古い版の動画には「内容が古い」を出す
 * - プレビュー：版の中身から、書き出さずにその場で作る動画（音声なし・仮の長さ）
 */
export function CourseVideoDialog({
  open,
  onOpenChange,
  title,
  versionId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  versionId: string | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>動画：{title}</DialogTitle>
          <DialogDescription>
            「書き出した動画」は受講者が見る動画です。「プレビュー」は教材の内容からその場で作る確認用の動画です（音声なし・長さは見積もり）。
          </DialogDescription>
        </DialogHeader>
        {open && versionId && <Body key={versionId} versionId={versionId} />}
      </DialogContent>
    </Dialog>
  );
}

function Body({ versionId }: { versionId: string }) {
  const [version, setVersion] = useState<VersionInfo | null | undefined>(undefined);
  const [videos, setVideos] = useState<VideoInfo[] | null>(null);
  const reloadVideos = useCallback(() => {
    void getVersionVideosAction(versionId).then(setVideos);
  }, [versionId]);
  useEffect(() => {
    let alive = true;
    // サーバーアクションは順番に動くので、1つずつ待つ
    void (async () => {
      const v = await getVersionVideosAction(versionId);
      if (!alive) return;
      setVideos(v);
      const ver = await getVersionAction(versionId);
      if (alive) setVersion(ver);
    })();
    return () => {
      alive = false;
    };
  }, [versionId]);

  if (videos === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        読み込んでいます…
      </p>
    );
  }

  return (
    <Tabs defaultValue={videos.length > 0 ? "rendered" : "preview"}>
      <TabsList>
        <TabsTrigger value="rendered">書き出した動画（{videos.length}）</TabsTrigger>
        <TabsTrigger value="preview">プレビュー（書き出し前）</TabsTrigger>
      </TabsList>
      <TabsContent value="rendered" className="mt-3 flex flex-col gap-6">
        {version !== undefined && (
          <RenderPanel versionId={versionId} canRequest={version?.status === "approved"} onFinished={reloadVideos} />
        )}
        {videos.length === 0 && (
          <p className="text-sm text-muted-foreground">
            この版の動画はまだ書き出されていません。受講者には動画で配信できません（スライドで配信できます）。
          </p>
        )}
        {videos.map((v) => (
          <RenderedVideo key={v.id} v={v} versionId={versionId} sources={version ? deckSourceList(version.deck.slides) : null} />
        ))}
      </TabsContent>
      <TabsContent value="preview" className="mt-3">
        {version === undefined ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            読み込んでいます…
          </p>
        ) : version ? (
          <LessonVideoPreview deck={version.deck} id={version.courseSlug} />
        ) : (
          <p className="text-sm text-muted-foreground">教材の内容を読み込めませんでした。</p>
        )}
      </TabsContent>
    </Tabs>
  );
}

function RenderedVideo({
  v,
  versionId,
  sources,
}: {
  v: VideoInfo;
  versionId: string;
  /** その版の出典（版を読み込めていないときは null） */
  sources: { public: string[]; policy: string[] } | null;
}) {
  // 署名付き URL の期限（1時間）の前に取り直し、再生位置を保ったまま差し替える
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !v.url) return;
    return keepSourceFresh(el, {
      everySec: v.urlRefreshSec,
      fetch: async () => (await getVersionVideosAction(versionId)).find((x) => x.id === v.id)?.url ?? null,
    });
  }, [v.id, v.url, v.urlRefreshSec, versionId]);
  return (
    <section className="flex flex-col gap-2">
      {v.stale && (
        <p className="text-xs text-warning">
          <Badge variant="warning" className="mr-2">
            内容が古い
          </Badge>
          この教材には新しい版があります。この動画は古い版の内容です（新しい版を開いて「動画にする」で作り直せます）。
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {v.tenantName ? `${v.tenantName} 向け` : "全社共通"}・長さ {fmt(v.durationSec)}・チャプター {v.chapters.length}
        {v.renderedAt && `・書き出し ${new Date(v.renderedAt).toLocaleDateString("ja-JP")}`}・ハッシュ {v.sha256.slice(0, 12)}…
      </p>
      {v.url ? (
        // 管理者の確認用（早送りの制限なし）
        <video
          ref={ref}
          src={v.url}
          poster={v.posterUrl ?? undefined}
          controls
          playsInline
          preload="metadata"
          controlsList="nodownload"
          className="aspect-video w-full rounded-md bg-black"
        />
      ) : (
        <p className="text-sm text-destructive">動画の保存先（R2）が設定されていないため、再生できません。</p>
      )}
      {v.voiceCredit && <p className="text-xs text-muted-foreground">ナレーション　{v.voiceCredit}</p>}
      {sources && <VideoSources sources={sources} />}
      <ol className="text-xs text-muted-foreground">
        {v.chapters.map((c) => (
          <li key={c.index} className="flex gap-2">
            <span className="tabular-nums">{fmt(c.start)}</span>
            <span>{c.title}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
