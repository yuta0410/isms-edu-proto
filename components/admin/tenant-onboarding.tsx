"use client";

import { useMemo, useState, useTransition } from "react";
import { Mail, Plus, Send, Trash2, X } from "lucide-react";

import { createTenantAction, inviteAdminAction, setTenantStatusAction } from "@/app/admin/tenants/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  ADMIN_ROLES,
  type AdminInput,
  MAX_ADMINS,
  PLAN_CHOICES,
  type PlanChoice,
  suggestSlug,
  uniqueSlug,
  validateAdmin,
  validateNewTenant,
} from "@/lib/tenant-onboarding";

/** 画面に渡す管理者の行（lib/dal/tenant-admin.ts の TenantAdminRow と同じ形） */
export interface AdminRowView {
  tenantId: string;
  name: string;
  email: string;
  role: "tenant_owner" | "tenant_admin";
  hasPassword: boolean;
  invitedAt: string | null;
}

type InviteView = { to: string; sent: boolean; error?: string };

const ROLE_LABEL: Record<string, string> = Object.fromEntries(ADMIN_ROLES.map((r) => [r.value, r.label]));
const emptyAdmin = (): AdminInput => ({ name: "", email: "", role: "tenant_owner" });

function inviteSummary(invites: InviteView[]): string {
  const sent = invites.filter((i) => i.sent).map((i) => i.to);
  const failed = invites.filter((i) => !i.sent).map((i) => i.to);
  return [
    sent.length ? `招待メールを送りました（${sent.join("、")}）` : "",
    failed.length ? `送れなかった宛先：${failed.join("、")}（一覧の「招待を送り直す」から送れます）` : "",
  ]
    .filter(Boolean)
    .join("。");
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** 新規テナント開設のフォーム（運営だけに出す） */
export function NewTenantForm({ takenSlugs, onClose, onDone }: { takenSlugs: string[]; onClose: () => void; onDone: (message: string) => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [plan, setPlan] = useState<PlanChoice>(PLAN_CHOICES[0].code);
  const [admins, setAdmins] = useState<AdminInput[]>([emptyAdmin()]);
  const [renewalOn, setRenewalOn] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [pending, start] = useTransition();
  const taken = useMemo(() => new Set(takenSlugs), [takenSlugs]);

  function changeName(v: string) {
    setName(v);
    if (!slugEdited) setSlug(v.trim() ? uniqueSlug(suggestSlug(v), taken) : "");
  }
  function changeAdmin(i: number, patch: Partial<AdminInput>) {
    setAdmins((xs) => xs.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const input = { name, slug: slug.trim().toLowerCase(), plan, admins, renewalOn, note };
    const errs = validateNewTenant(input);
    if (taken.has(input.slug)) errs.push(`識別名「${input.slug}」はすでに使われています`);
    setErrors(errs);
    if (errs.length) return;
    if (!confirm(`「${name.trim()}」を開設し、管理者 ${admins.length} 人に招待メールを送ります。よろしいですか？`)) return;
    start(async () => {
      const res = await createTenantAction(input);
      if (!res.ok) return setErrors(res.errors ?? ["開設できませんでした"]);
      onDone(`「${name.trim()}」を開設しました。${inviteSummary(res.invites ?? [])}`);
    });
  }

  return (
    <Card className="mb-6" data-testid="new-tenant-form">
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>新規テナント開設</CardTitle>
          <CardDescription>
            会社を作成してプランを割り当て、管理者に招待メール（パスワード設定のリンク。有効期限72時間）を送ります。会社の削除は画面では行いません。
          </CardDescription>
        </div>
        <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground" aria-label="閉じる">
          <X className="size-4" />
        </button>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="会社名（必須）">
              <Input value={name} onChange={(e) => changeName(e.target.value)} maxLength={100} placeholder="株式会社〇〇" disabled={pending} />
            </Field>
            <Field label="識別名（必須）" hint="英小文字・数字・ハイフン。会社名から案を出します（英字がない会社名は tenant-〇〇）。あとから変えられません">
              <Input
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value.toLowerCase());
                  setSlugEdited(true);
                }}
                maxLength={40}
                placeholder="acme"
                disabled={pending}
                className="font-mono"
              />
            </Field>
            <Field label="プラン">
              <select
                value={plan}
                onChange={(e) => setPlan(e.target.value as PlanChoice)}
                disabled={pending}
                className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
              >
                {PLAN_CHOICES.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="契約の更新日（任意）">
              <Input type="date" value={renewalOn} onChange={(e) => setRenewalOn(e.target.value)} disabled={pending} />
            </Field>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">管理者（1人以上。招待メールを送ります）</legend>
            {admins.map((a, i) => (
              <div key={i} className="grid gap-2 md:grid-cols-[1fr_1.4fr_auto_auto]">
                <Input aria-label={`管理者${i + 1}の氏名`} value={a.name} onChange={(e) => changeAdmin(i, { name: e.target.value })} placeholder="氏名" maxLength={100} disabled={pending} />
                <Input
                  aria-label={`管理者${i + 1}のメールアドレス`}
                  type="email"
                  value={a.email}
                  onChange={(e) => changeAdmin(i, { email: e.target.value })}
                  placeholder="name@example.co.jp"
                  maxLength={254}
                  disabled={pending}
                />
                <select
                  aria-label={`管理者${i + 1}の役割`}
                  value={a.role}
                  onChange={(e) => changeAdmin(i, { role: e.target.value as AdminInput["role"] })}
                  disabled={pending}
                  className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
                >
                  {ADMIN_ROLES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <Button type="button" variant="ghost" size="sm" onClick={() => setAdmins((xs) => xs.filter((_, j) => j !== i))} disabled={pending || admins.length === 1} aria-label={`管理者${i + 1}を外す`}>
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))}
            {admins.length < MAX_ADMINS && (
              <Button type="button" variant="outline" size="sm" className="w-fit gap-2" onClick={() => setAdmins((xs) => [...xs, { ...emptyAdmin(), role: "tenant_admin" }])} disabled={pending}>
                <Plus className="size-3.5" />
                管理者を追加
              </Button>
            )}
          </fieldset>

          <Field label="メモ（任意。運営だけが見ます）">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} disabled={pending} />
          </Field>

          {errors.length > 0 && (
            <ul role="alert" className="list-disc rounded-md border border-destructive/40 bg-destructive/5 px-6 py-2 text-sm text-destructive">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <Button type="submit" disabled={pending} className="gap-2">
              <Send className="size-3.5" />
              {pending ? "開設しています…" : "開設して招待メールを送る"}
            </Button>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              やめる
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** 一覧の「管理者」欄：招待の状況・送り直し・追加招待（運営だけ） */
export function TenantAdminsCell({ tenantId, admins, onNotice }: { tenantId: string; admins: AdminRowView[]; onNotice: (m: string) => void }) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<AdminInput>({ name: "", email: "", role: "tenant_admin" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function resend(a: AdminRowView) {
    if (!confirm(`${a.name} さんに招待メールを送り直します（前に送ったリンクは使えなくなります）。よろしいですか？`)) return;
    start(async () => {
      const res = await inviteAdminAction(tenantId, { name: a.name, email: a.email, role: a.role }, true);
      onNotice(res.ok && res.invite ? (res.invite.sent ? `招待メールを送り直しました（${res.invite.to}）` : `招待を作り直しましたが、メールを送れませんでした（${res.invite.to}）`) : (res.error ?? "送り直せませんでした"));
    });
  }
  function add(e: React.FormEvent) {
    e.preventDefault();
    const err = validateAdmin(draft);
    if (err) return setError(err);
    start(async () => {
      const res = await inviteAdminAction(tenantId, draft);
      if (!res.ok) return setError(res.error ?? "招待できませんでした");
      setAdding(false);
      setDraft({ name: "", email: "", role: "tenant_admin" });
      setError(null);
      onNotice(res.invite?.sent ? `招待メールを送りました（${res.invite.to}）` : `招待を登録しましたが、メールを送れませんでした（${res.invite?.to ?? ""}）`);
    });
  }

  return (
    <div className="flex min-w-56 flex-col gap-1">
      {admins.length === 0 && <span className="text-xs text-muted-foreground">未招待</span>}
      {admins.map((a) => (
        <div key={a.email} className="flex flex-wrap items-center gap-x-2 text-xs">
          <span className="font-medium text-foreground">{a.name}</span>
          <span className="text-muted-foreground">{ROLE_LABEL[a.role]}</span>
          {a.hasPassword ? (
            <span className="text-muted-foreground">設定済み</span>
          ) : (
            <>
              <span className="text-warning">招待中</span>
              <button type="button" className="text-primary underline-offset-2 hover:underline disabled:opacity-50" onClick={() => resend(a)} disabled={pending}>
                招待を送り直す
              </button>
            </>
          )}
        </div>
      ))}
      {adding ? (
        <form onSubmit={add} className="mt-1 flex flex-col gap-1">
          <Input aria-label="追加する管理者の氏名" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="氏名" className="h-8 text-xs" disabled={pending} />
          <Input aria-label="追加する管理者のメールアドレス" type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} placeholder="メールアドレス" className="h-8 text-xs" disabled={pending} />
          <select
            aria-label="追加する管理者の役割"
            value={draft.role}
            onChange={(e) => setDraft({ ...draft, role: e.target.value as AdminInput["role"] })}
            className="h-8 rounded-md border border-input bg-transparent px-2 text-xs"
            disabled={pending}
          >
            {ADMIN_ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
          {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
          <span className="flex gap-1">
            <Button type="submit" size="sm" className="h-7 gap-1 text-xs" disabled={pending}>
              <Mail className="size-3" />
              招待する
            </Button>
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => setAdding(false)} disabled={pending}>
              やめる
            </Button>
          </span>
        </form>
      ) : (
        <button type="button" className="w-fit text-xs text-primary underline-offset-2 hover:underline" onClick={() => setAdding(true)}>
          ＋ 管理者を招待
        </button>
      )}
    </div>
  );
}

/** 稼働中 ⇄ 停止中の切り替え（運営だけ） */
export function TenantStatusButton({ tenantId, name, suspended, onNotice }: { tenantId: string; name: string; suspended: boolean; onNotice: (m: string) => void }) {
  const [pending, start] = useTransition();
  function toggle() {
    const msg = suspended
      ? `「${name}」を再開します。管理者と受講者が、また使えるようになります。よろしいですか？`
      : `「${name}」を停止します。停止中は、この会社の管理者と受講者がログインできません（データは消えません）。よろしいですか？`;
    if (!confirm(msg)) return;
    start(async () => {
      const res = await setTenantStatusAction(tenantId, suspended ? "active" : "suspended");
      onNotice(res.ok ? `「${name}」を${suspended ? "再開" : "停止"}しました` : (res.error ?? "状態を変えられませんでした"));
    });
  }
  return (
    <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={toggle} disabled={pending}>
      {suspended ? "再開する" : "停止する"}
    </Button>
  );
}
