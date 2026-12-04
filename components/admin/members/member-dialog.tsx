"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { addMemberAction, updateMemberAction } from "@/app/admin/members/actions";
import type { Member } from "@/constants/members";
import type { GroupInfo } from "@/lib/dal/members";
import { ALL_GROUP } from "@/lib/members/csv";

/** 受講者の追加・編集。member を渡すと編集、null なら追加 */
export function MemberDialog({
  open,
  member,
  groups,
  onClose,
}: {
  open: boolean;
  member: Member | null;
  groups: GroupInfo[];
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        {/* key で開くたびに入力を初期化する */}
        {open && <MemberForm key={member?.id ?? "new"} member={member} groups={groups} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function MemberForm({ member, groups, onClose }: { member: Member | null; groups: GroupInfo[]; onClose: () => void }) {
  const custom = groups.filter((g) => g.kind === "custom").map((g) => g.name);
  const [selected, setSelected] = useState<string[]>(member?.groups.filter((g) => g !== ALL_GROUP) ?? []);
  const [newGroup, setNewGroup] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function toggle(g: string) {
    setSelected((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const input = {
      name: String(f.get("name") ?? ""),
      email: String(f.get("email") ?? ""),
      department: String(f.get("department") ?? ""),
      groups: newGroup.trim() ? [...selected, newGroup.trim()] : selected,
    };
    setError(null);
    startTransition(async () => {
      const r = member ? await updateMemberAction(member.id, input) : await addMemberAction(input);
      if (r.ok) onClose();
      else setError(r.error);
    });
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{member ? "受講者の編集" : "受講者の追加"}</DialogTitle>
        <DialogDescription>
          {member ? "氏名・メール・部署・所属グループを変更できます。" : "追加した受講者は「招待中」になります。招待メールの送信は配信時に行います。"}
        </DialogDescription>
      </DialogHeader>
      <Field label="氏名" htmlFor="m-name">
        <Input id="m-name" name="name" required maxLength={100} defaultValue={member?.name} autoFocus />
      </Field>
      <Field label="メールアドレス（任意）" htmlFor="m-email">
        <Input id="m-email" name="email" type="email" defaultValue={member?.email} placeholder="taro@example.co.jp" />
      </Field>
      <Field label="所属部署（任意）" htmlFor="m-dept">
        <Input id="m-dept" name="department" defaultValue={member?.department} />
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-xs font-medium text-muted-foreground">所属グループ（全社員には自動で入ります）</legend>
        <div className="flex flex-wrap gap-2">
          {custom.map((g) => (
            <label key={g} className="flex items-center gap-2 rounded-md border px-2 py-1 text-sm">
              <input type="checkbox" checked={selected.includes(g)} onChange={() => toggle(g)} />
              {g}
            </label>
          ))}
        </div>
        <Input
          value={newGroup}
          onChange={(e) => setNewGroup(e.target.value)}
          maxLength={50}
          placeholder="新しいグループを作って追加（任意）"
          aria-label="新しいグループ名"
        />
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          キャンセル
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "保存しています…" : member ? "保存する" : "追加する"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}
