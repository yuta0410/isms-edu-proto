"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";

import { sendCampaignAction } from "@/app/admin/phishing/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { buildTrainingMail, NOTICE_CONFIRM } from "@/lib/phishing/content";

export interface SendMember {
  id: string;
  name: string;
  department: string;
  hasEmail: boolean;
  active: boolean;
  groups: string[];
}

export interface SendGroup {
  id: string;
  name: string;
  memberCount: number;
}

/** 宛先の選択（グループ・個別）と、送る文面の見本、送信（確認してから） */
export function SendPanel({
  id,
  members,
  groups,
  mail,
  remaining,
  canEdit,
}: {
  id: string;
  members: SendMember[];
  groups: SendGroup[];
  mail: { senderName: string; subject: string; body: string; reportGuide: string };
  /** 今日送れる残りの通数 */
  remaining: number;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [noticed, setNoticed] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [pending, start] = useTransition();

  const groupNames = useMemo(() => new Set(groups.filter((g) => groupIds.includes(g.id)).map((g) => g.name)), [groups, groupIds]);
  const chosen = useMemo(
    () => members.filter((m) => memberIds.includes(m.id) || m.groups.some((g) => groupNames.has(g))),
    [members, memberIds, groupNames],
  );
  const sendable = chosen.filter((m) => m.active && m.hasEmail);
  const skipped = chosen.length - sendable.length;
  const shown = members.filter((m) => !q.trim() || `${m.name} ${m.department}`.includes(q.trim()));
  const preview = buildTrainingMail(mail, "（受講者のアドレス）", { link: "（受講者ごとの訓練用リンク）", report: "（受講者ごとの報告用リンク）" });
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const send = () =>
    start(async () => {
      setMessage(null);
      const r = await sendCampaignAction(id, { groupIds, memberIds, noticeConfirmed: noticed });
      setConfirming(false);
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      setMessage({ kind: "info", text: `${r.sent} 人に送りました${r.failed ? `（送れなかった人 ${r.failed} 人）` : ""}${r.skipped ? `。無効・メールアドレスのない ${r.skipped} 人は送っていません` : ""}。` });
      router.refresh();
    });

  return (
    <section className="flex flex-col gap-5 rounded-md border bg-card p-4 sm:p-6" aria-label="送信">
      <h2 className="font-heading text-sm font-semibold">送る相手と送信</h2>
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">グループで選ぶ</legend>
            {groups.length === 0 && <p className="text-xs text-muted-foreground">グループがありません。</p>}
            {groups.map((g) => (
              <label key={g.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={groupIds.includes(g.id)} onChange={() => setGroupIds((p) => toggle(p, g.id))} disabled={!canEdit || pending} />
                {g.name}（{g.memberCount} 人）
              </label>
            ))}
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">一人ずつ選ぶ</legend>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="名前・部署で絞り込む" className="h-8" />
            <div className="max-h-64 overflow-y-auto rounded-md border">
              {shown.map((m) => (
                <label key={m.id} className="flex items-center gap-2 border-b px-3 py-1.5 text-sm last:border-b-0">
                  <input
                    type="checkbox"
                    checked={memberIds.includes(m.id)}
                    onChange={() => setMemberIds((p) => toggle(p, m.id))}
                    disabled={!canEdit || pending || !m.active || !m.hasEmail}
                  />
                  <span className="flex-1">{m.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {!m.active ? "無効" : !m.hasEmail ? "メールアドレスなし" : m.department}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-sm" data-testid="phishing-recipients">
            送る人：<strong>{sendable.length}</strong> 人
            {skipped > 0 && <span className="text-xs text-muted-foreground">（無効・メールアドレスのない {skipped} 人は送りません）</span>}
            <span className="block text-xs text-muted-foreground">今日送れる残り：{remaining} 通</span>
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">送る文面の見本</p>
          <div className="rounded-md border bg-muted/30 p-3 text-xs">
            <p>差出人：{preview.fromName} &lt;no-reply@e-and-n.co.jp&gt;</p>
            <p className="mb-2">件名：{preview.subject}</p>
            <pre className="font-sans text-xs leading-relaxed whitespace-pre-wrap">{preview.text}</pre>
          </div>
        </div>
      </div>

      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={`text-sm ${message.kind === "error" ? "text-destructive" : "text-success"}`}>
          {message.text}
        </p>
      )}
      {confirming ? (
        <div className="flex flex-col gap-3 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm" data-testid="phishing-confirm">
          <span>{sendable.length} 人に今すぐ訓練メールを送ります。送った後は文面を直せません。</span>
          <label className="flex items-start gap-2 font-medium">
            <input
              type="checkbox"
              className="mt-1"
              checked={noticed}
              onChange={(e) => setNoticed(e.target.checked)}
              disabled={pending}
              data-testid="phishing-notice-confirm"
            />
            {NOTICE_CONFIRM}
          </label>
          <span className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setConfirming(false);
                setNoticed(false);
              }}
              disabled={pending}
            >
              やめる
            </Button>
            <Button onClick={send} disabled={pending || !noticed} className="gap-1">
              {pending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              送信を確定する
            </Button>
          </span>
        </div>
      ) : (
        <div className="flex justify-end">
          <Button onClick={() => setConfirming(true)} disabled={!canEdit || pending || sendable.length === 0 || sendable.length > remaining} className="gap-1">
            <Send className="size-4" />
            今すぐ送る
          </Button>
        </div>
      )}
      {sendable.length > remaining && <p className="text-xs text-destructive">今日送れる残りの通数を超えています。相手を減らすか、明日以降に送ってください。</p>}
    </section>
  );
}
