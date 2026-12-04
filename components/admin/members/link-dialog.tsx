"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { issueLearnerLinkAction } from "@/app/admin/members/actions";
import type { Member } from "@/constants/members";

type Result = { ok: true; url: string; expiresAt: string } | { ok: false; error: string };

/**
 * 受講リンクの発行（メールアドレスのない職員や、紙・チャットで渡したいとき用）。
 * 開くたびに新しいリンクを発行する。リンクの中身は DB に残らないため、この画面を閉じると再表示できない。
 */
export function LinkDialog({ member, onClose }: { member: Member | null; onClose: () => void }) {
  return (
    <Dialog open={member !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>受講リンクの発行</DialogTitle>
          <DialogDescription>
            {member?.name} さん専用のリンクです。本人にだけ渡してください。1回使うと無効になり、その端末では30日間ログインしたままになります。
          </DialogDescription>
        </DialogHeader>
        {member && <Issued key={member.id} memberId={member.id} />}
      </DialogContent>
    </Dialog>
  );
}

function Issued({ memberId }: { memberId: string }) {
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    void issueLearnerLinkAction(memberId).then((r) => alive && setResult(r));
    return () => {
      alive = false;
    };
  }, [memberId]);

  if (!result) return <p className="text-sm text-muted-foreground">発行しています…</p>;
  if (!result.ok)
    return (
      <p role="alert" className="text-sm text-destructive">
        {result.error}
      </p>
    );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Input readOnly value={result.url} className="font-mono text-xs" aria-label="受講リンク" onFocus={(e) => e.target.select()} />
        <Button
          variant="outline"
          size="sm"
          className="shrink-0 gap-1"
          onClick={async () => {
            await navigator.clipboard.writeText(result.url).catch(() => undefined);
            setCopied(true);
          }}
        >
          {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
          {copied ? "コピー済み" : "コピー"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">有効期限：{result.expiresAt}（日本時間）</p>
    </div>
  );
}
