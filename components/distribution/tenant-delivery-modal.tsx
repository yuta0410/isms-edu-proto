"use client";

import { useEffect, useState, useTransition } from "react";
import { AlertTriangle, BellRing, CalendarClock, CheckCircle2, Clapperboard, Loader2, Mail, Send, Users } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  createDeliveryAction,
  getDeliveryOptionsAction,
  previewDeliveryAction,
} from "@/app/admin/distribution/actions";

type Group = { id: string; name: string; member_count: number };
type Quota = { sentToday: number; limit: number; remaining: number };
type Preview = { courseTitle: string | null; hasVideo: boolean; targets: number; withEmail: number; quota: Quota };
type Result =
  | { ok: true; sent: number; failed: number; noEmail: number }
  | { ok: false; error: string; quota?: Quota & { needed: number } };

function todayJst(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
}
function plusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 会社の管理者の配信設定：グループ・受講期限を選び、対象者に受講リンク付きの案内を送る */
export function TenantDeliveryModal({
  open,
  onOpenChange,
  courseTitle,
  courseSlug,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  courseTitle: string;
  courseSlug: string | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open &&
          (courseSlug ? (
            <DeliveryForm key={courseSlug} courseSlug={courseSlug} courseTitle={courseTitle} onClose={() => onOpenChange(false)} />
          ) : (
            <DialogHeader>
              <DialogTitle>配信設定</DialogTitle>
              <DialogDescription>
                この教材はまだ教材ライブラリに保存されていないため、配信できません。保存した後、教材ライブラリの「配信設定」から配信してください。
              </DialogDescription>
            </DialogHeader>
          ))}
      </DialogContent>
    </Dialog>
  );
}

function DeliveryForm({ courseSlug, courseTitle, onClose }: { courseSlug: string; courseTitle: string; onClose: () => void }) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [dueOn, setDueOn] = useState(() => plusDays(todayJst(), 30));
  const [autoRemind, setAutoRemind] = useState(true);
  // 受講形式（動画がある教材だけ選べる。V07）
  const [asVideo, setAsVideo] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [sending, startSending] = useTransition();

  // 開いたとき：グループの一覧（初期値は「全社員」）
  useEffect(() => {
    let alive = true;
    void getDeliveryOptionsAction().then((r) => {
      if (!alive) return;
      if ("error" in r) return setLoadError(r.error);
      setGroups(r.groups);
      const all = r.groups.find((g) => g.name === "全社員");
      setSelected(all ? [all.id] : []);
    });
    return () => {
      alive = false;
    };
  }, []);

  // グループを選び直すたびに、対象人数と今日の残り送信数を確かめる
  // （サーバーアクションは1つずつ順番に動くため、グループの読み込みが終わるまでは問い合わせない）
  useEffect(() => {
    if (!groups) return;
    let alive = true;
    void previewDeliveryAction(courseSlug, selected).then((r) => {
      if (alive && !("error" in r)) setPreview(r);
    });
    return () => {
      alive = false;
    };
  }, [courseSlug, selected, groups]);

  const over = preview ? preview.withEmail > preview.quota.remaining : false;
  const canSend = !!preview && preview.targets > 0 && !over && !!dueOn && !sending;

  function toggle(id: string) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function send() {
    startSending(async () => {
      setResult(
        await createDeliveryAction({
          courseSlug,
          groupIds: selected,
          dueOn,
          autoRemind,
          learningMode: asVideo && preview?.hasVideo ? "video" : "slides",
        }),
      );
    });
  }

  if (result?.ok) {
    return (
      <div className="flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-success" />
            配信しました
          </DialogTitle>
          <DialogDescription>「{preview?.courseTitle ?? courseTitle}」の受講案内を、受講者ごとの受講リンク付きで送りました。</DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-1 text-sm">
          <li>送信：{result.sent} 通</li>
          {result.failed > 0 && <li className="text-destructive">送信に失敗：{result.failed} 通（「配信と進捗」の送信履歴で理由を確認し、リマインドで送り直せます）</li>}
          {result.noEmail > 0 && (
            <li className="text-muted-foreground">
              メールアドレスがない受講者：{result.noEmail} 名（受講者管理の「受講リンク」から発行して渡してください）
            </li>
          )}
        </ul>
        <div className="flex justify-end border-t pt-4">
          <Button onClick={onClose}>閉じる</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Send className="size-4 text-primary" />
          配信設定
        </DialogTitle>
        <DialogDescription>
          教材「{courseTitle}」を配信するグループと受講期限を選びます。対象者には、本人専用の受講リンク付きのメールが届きます。
        </DialogDescription>
      </DialogHeader>

      {loadError && <p role="alert" className="text-sm text-destructive">{loadError}</p>}

      <div>
        <p className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Users className="size-3.5" />
          配信するグループ（複数選択可）
        </p>
        {!groups ? (
          <p className="text-sm text-muted-foreground">読み込んでいます…</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {groups.map((g) => (
              <label key={g.id} className="flex items-center gap-2 rounded-md border px-2 py-1 text-sm">
                <input type="checkbox" checked={selected.includes(g.id)} onChange={() => toggle(g.id)} />
                {g.name}
                <span className="text-xs text-muted-foreground">{g.member_count}名</span>
              </label>
            ))}
          </div>
        )}
      </div>

      <div>
        <label htmlFor="dist-due" className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <CalendarClock className="size-3.5" />
          受講期限
        </label>
        <Input
          id="dist-due"
          type="date"
          value={dueOn}
          min={todayJst()}
          max={plusDays(todayJst(), 366)}
          onChange={(e) => setDueOn(e.target.value)}
          className="sm:max-w-[12rem]"
        />
        <label className="mt-2 flex cursor-pointer items-center justify-between gap-4 rounded-md border px-4 py-2 text-sm">
          <span className="flex items-center gap-2">
            <BellRing className={`size-4 ${autoRemind ? "text-primary" : "text-muted-foreground"}`} />
            期限の3日前に未受講者へ自動リマインドを送る
          </span>
          <Switch checked={autoRemind} onCheckedChange={setAutoRemind} />
        </label>
        {preview?.hasVideo && (
          <label className="mt-2 flex cursor-pointer items-center justify-between gap-4 rounded-md border px-4 py-2 text-sm">
            <span className="flex flex-col">
              <span className="flex items-center gap-2">
                <Clapperboard className={`size-4 ${asVideo ? "text-primary" : "text-muted-foreground"}`} />
                動画で受講する（ナレーション付き）
              </span>
              <span className="pl-6 text-xs text-muted-foreground">
                最後まで見ると確認テストに進めます（早送りはできません）。オフのときはスライドで受講します
              </span>
            </span>
            <Switch checked={asVideo} onCheckedChange={setAsVideo} />
          </label>
        )}
      </div>

      {preview && (
        <div className="flex flex-col gap-1 rounded-md border bg-muted/30 px-4 py-2 text-sm">
          <span className="flex items-center gap-2">
            <Mail className="size-4 text-muted-foreground" />
            対象 {preview.targets} 名（メールで送る {preview.withEmail} 名
            {preview.targets > preview.withEmail && `・メールアドレスなし ${preview.targets - preview.withEmail} 名`}）
          </span>
          <span className="text-xs text-muted-foreground">
            今日送れるメールの残り：{preview.quota.remaining} 通（1日 {preview.quota.limit} 通まで）
          </span>
        </div>
      )}
      {over && preview && (
        <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          今日送れるメールの上限を超えるため配信できません（必要 {preview.withEmail} 通・残り {preview.quota.remaining} 通）。グループを減らすか、明日以降に配信してください。
        </p>
      )}
      {result && !result.ok && (
        <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {result.error}
        </p>
      )}

      <div className="flex items-center justify-end gap-2 border-t pt-4">
        <Button variant="outline" onClick={onClose} disabled={sending}>
          キャンセル
        </Button>
        <Button onClick={send} disabled={!canSend} className="gap-2">
          {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          {sending ? `${preview?.withEmail ?? 0} 名に送信しています…` : "配信してメールを送る"}
        </Button>
      </div>
    </div>
  );
}
