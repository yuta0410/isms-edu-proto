"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { createGroupAction, deleteGroupAction, renameGroupAction } from "@/app/admin/members/actions";
import type { GroupInfo } from "@/lib/dal/members";

/** グループの管理（追加・名前の変更・削除）。「全社員」は固定 */
export function GroupsDialog({ open, groups, onClose }: { open: boolean; groups: GroupInfo[]; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error ?? "保存できませんでした");
      else after?.();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && (setError(null), setEditing(null), onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>グループの管理</DialogTitle>
          <DialogDescription>
            配信の対象として使うグループです。「全社員」には全員が自動で入ります。配信の対象になっているグループは削除できません。
          </DialogDescription>
        </DialogHeader>

        <ul className="divide-y border-y">
          {groups.map((g) => (
            <li key={g.id} className="flex items-center gap-2 py-2 text-sm">
              {editing === g.id ? (
                <form
                  className="flex flex-1 items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = String(new FormData(e.currentTarget).get("name") ?? "");
                    run(() => renameGroupAction(g.id, name), () => setEditing(null));
                  }}
                >
                  <Input name="name" defaultValue={g.name} maxLength={50} autoFocus aria-label="グループ名" />
                  <Button type="submit" size="sm" disabled={pending}>
                    保存
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    やめる
                  </Button>
                </form>
              ) : (
                <>
                  <span className="flex-1 font-medium">{g.name}</span>
                  <span className="w-16 text-right text-xs text-muted-foreground tabular-nums">{g.member_count} 名</span>
                  {g.kind === "custom" ? (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(g.id)} disabled={pending}>
                        名前を変更
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        disabled={pending || g.in_use}
                        title={g.in_use ? "配信の対象になっているため削除できません" : undefined}
                        onClick={() => {
                          if (confirm(`グループ「${g.name}」を削除しますか？（受講者は削除されません）`)) run(() => deleteGroupAction(g.id));
                        }}
                      >
                        削除
                      </Button>
                    </>
                  ) : (
                    <span className="w-40 text-right text-xs text-muted-foreground">固定</span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>

        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const name = String(new FormData(form).get("name") ?? "");
            run(() => createGroupAction(name), () => form.reset());
          }}
        >
          <Input name="name" maxLength={50} required placeholder="新しいグループ名（例：夜勤）" aria-label="新しいグループ名" />
          <Button type="submit" disabled={pending}>
            追加
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
