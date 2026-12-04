"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Plus, ScanSearch, Trash2 } from "lucide-react";

import {
  deactivatePolicyAction,
  getPolicyReviewAction,
  savePolicyReviewAction,
} from "@/app/admin/materials/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { PolicyReview } from "@/lib/dal/policies";
import { POLICY_RULE_CATEGORY_LABELS } from "@/lib/deck-rules";

interface EditRule {
  key: string;
  id: string | null;
  category: string;
  value: string;
  articleRef: string;
  sourceExcerpt: string;
  enabled: boolean;
  excerptFound: boolean | null;
}

/**
 * 抽出したルールの確認・修正（T13）。管理者が内容を確かめ、「確認して有効にする」まで教材生成には使わない。
 * 抽出元の条文が書き起こした本文に見つからないルールには注意を出す（AI の読み違いの目印）。
 */
export function PolicyReviewDialog({
  policyId,
  onOpenChange,
  onSaved,
}: {
  policyId: string | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [data, setData] = useState<PolicyReview | null>(null);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [rules, setRules] = useState<EditRule[]>([]);
  const [saving, setSaving] = useState<"save" | "activate" | "deactivate" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!policyId) return;
    let alive = true;
    void getPolicyReviewAction(policyId).then((d) => {
      if (!alive) return;
      setData(d);
      setTitle(d?.title ?? "");
      setRules(
        (d?.rules ?? []).map((r) => ({
          key: r.id,
          id: r.id,
          category: r.category,
          value: r.value,
          articleRef: r.articleRef,
          sourceExcerpt: r.sourceExcerpt,
          enabled: r.status !== "disabled",
          excerptFound: r.excerptFound,
        })),
      );
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [policyId]);

  function update(key: string, patch: Partial<EditRule>) {
    setRules((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  async function save(activate: boolean) {
    if (!policyId) return;
    setSaving(activate ? "activate" : "save");
    setError(null);
    const res = await savePolicyReviewAction(policyId, {
      title,
      activate,
      rules: rules.map(({ id, category, value, articleRef, sourceExcerpt, enabled }) => ({ id, category, value, articleRef, sourceExcerpt, enabled })),
    });
    setSaving(null);
    if (!res.ok) {
      setError(res.error ?? "保存できませんでした");
      return;
    }
    onSaved();
    onOpenChange(false);
  }

  async function deactivate() {
    if (!policyId) return;
    setSaving("deactivate");
    const { ok } = await deactivatePolicyAction(policyId);
    setSaving(null);
    if (!ok) {
      setError("有効化を取り消せませんでした（編集の権限がない可能性があります）");
      return;
    }
    onSaved();
    onOpenChange(false);
  }

  const active = data?.status === "active";
  const enabledCount = rules.filter((r) => r.enabled).length;

  return (
    <Dialog open={!!policyId} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ScanSearch className="size-4 text-primary" />
            抽出したルールの確認・修正
          </DialogTitle>
          <DialogDescription>
            AI が規定から抜き出したルールです。内容と条番号を確かめ、必要なら直してください。
            「確認して有効にする」を押すまで、教材の生成には使われません。
          </DialogDescription>
        </DialogHeader>

        {loading || !data ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            読み込んでいます…
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{data.fileName}</span>
              {active ? <Badge variant="success">有効（教材生成に使用中）</Badge> : <Badge variant="warning">確認待ち</Badge>}
              {!data.hasText && <span>（本文の書き起こしはありません）</span>}
            </div>
            <div>
              <label htmlFor="policy-title" className="mb-1 block text-xs font-medium text-muted-foreground">
                規定の名称（教材の出典に「社内規定「名称」第○条」と表示）
              </label>
              <Input id="policy-title" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
            </div>

            <ul className="flex flex-col gap-2">
              {rules.map((r, i) => (
                <li key={r.key} className={`rounded-md border p-4 ${r.enabled ? "" : "opacity-60"}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                    <select
                      aria-label="カテゴリ"
                      value={r.category}
                      onChange={(e) => update(r.key, { category: e.target.value })}
                      className="h-8 rounded-md border bg-background px-2 text-xs"
                    >
                      {[...new Set([r.category, ...POLICY_RULE_CATEGORY_LABELS])].map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <Input
                      aria-label="条番号"
                      value={r.articleRef}
                      maxLength={40}
                      placeholder="条番号（例：第4条第2項）"
                      onChange={(e) => update(r.key, { articleRef: e.target.value })}
                      className="h-8 w-44 text-xs"
                    />
                    <label className="ml-auto flex items-center gap-2 text-xs">
                      <Switch checked={r.enabled} onCheckedChange={(v) => update(r.key, { enabled: v })} aria-label={`ルール${i + 1}を教材に使う`} />
                      {r.enabled ? "使う" : "使わない"}
                    </label>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-destructive"
                      onClick={() => setRules((rs) => rs.filter((x) => x.key !== r.key))}
                      aria-label={`ルール${i + 1}を削除`}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  <Input
                    aria-label="規定値"
                    value={r.value}
                    maxLength={80}
                    placeholder="規定値（例：パスワードは12文字以上とする）"
                    onChange={(e) => update(r.key, { value: e.target.value })}
                    className="mt-2"
                  />
                  <Textarea
                    aria-label="抽出元の条文"
                    rows={2}
                    value={r.sourceExcerpt}
                    maxLength={400}
                    placeholder="根拠の条文（原文）"
                    onChange={(e) => update(r.key, { sourceExcerpt: e.target.value, excerptFound: null })}
                    className="mt-2 text-xs"
                  />
                  {r.excerptFound === false && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-warning">
                      <AlertTriangle className="size-3.5" />
                      この条文が書き起こした本文に見つかりません。原本と照らして確認してください
                    </p>
                  )}
                </li>
              ))}
              {rules.length === 0 && (
                <li className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
                  抽出されたルールがありません。下のボタンから手で追加できます。
                </li>
              )}
            </ul>
            <Button
              variant="outline"
              size="sm"
              className="self-start gap-1"
              onClick={() =>
                setRules((rs) => [
                  ...rs,
                  { key: `new-${Date.now()}`, id: null, category: "その他", value: "", articleRef: "", sourceExcerpt: "", enabled: true, excerptFound: null },
                ])
              }
            >
              <Plus className="size-4" />
              ルールを追加
            </Button>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          <div>
            {active && (
              <Button variant="ghost" size="sm" disabled={!!saving} onClick={() => void deactivate()}>
                {saving === "deactivate" && <Loader2 className="size-4 animate-spin" />}
                有効化を取り消す
              </Button>
            )}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant="outline" disabled={!!saving || loading} onClick={() => void save(false)}>
              {saving === "save" && <Loader2 className="size-4 animate-spin" />}
              保存
            </Button>
            {!active && (
              <Button disabled={!!saving || loading || enabledCount === 0} onClick={() => void save(true)} className="gap-2">
                {saving === "activate" ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
                確認して有効にする（{enabledCount}件を使う）
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
