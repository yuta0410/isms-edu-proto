"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requestLinkAction, type RequestLinkState } from "@/app/learn/actions";

/** メールアドレスで新しい受講リンクを受け取る */
export function RequestLinkForm() {
  const [state, action, pending] = useActionState<RequestLinkState, FormData>(requestLinkAction, { status: "idle" });
  if (state.status === "sent") {
    return (
      <p role="status" className="rounded-md border border-success/40 bg-success/10 px-4 py-2 text-sm">
        登録されているメールアドレスであれば、新しい受講リンクを送りました。メールをご確認ください（届くまで数分かかることがあります）。
      </p>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2">
      <label htmlFor="learn-email" className="text-xs font-medium text-muted-foreground">
        メールアドレス
      </label>
      <Input id="learn-email" name="email" type="email" required autoComplete="email" placeholder="you@example.co.jp" />
      {state.status === "error" && (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "受け付けています…" : "新しい受講リンクを受け取る"}
      </Button>
      <p className="text-xs text-muted-foreground">
        メールアドレスが登録されていない方は、社内の教育担当者に受講リンクの発行を依頼してください。
      </p>
    </form>
  );
}
