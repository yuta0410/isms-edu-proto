"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles, Trash2 } from "lucide-react";

import { deleteCampaignAction, generateMailAction, saveCampaignAction } from "@/app/admin/phishing/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  checkContent,
  DEFAULT_HINTS,
  DIFFICULTIES,
  LINK_PLACEHOLDER,
  SENDER_KINDS,
  THEME_EXAMPLES,
  trainingSenderName,
  type SenderKind,
} from "@/lib/phishing/content";

export interface EditorValue {
  title: string;
  theme: string;
  difficulty: string;
  senderKind: string;
  senderName: string;
  subject: string;
  body: string;
  hints: string[];
  reportGuide: string;
  source: "ai" | "manual";
}

export const EMPTY_CAMPAIGN: EditorValue = {
  title: "",
  theme: "",
  difficulty: "normal",
  senderKind: "internal",
  senderName: "",
  subject: "",
  body: `○○様\n\n（ここに本文を書きます）\n\n${LINK_PLACEHOLDER}\n\n（署名）`,
  hints: [],
  reportGuide: "",
  source: "manual",
};

const selectClass = "h-9 w-full rounded-md border bg-background px-3 text-sm";

function Field({ label, note, children }: { label: string; note?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
    </label>
  );
}

/** 訓練の作成・編集（下書き）。AI で作るか、手で書くか。どちらも管理者が確かめてから保存する */
export function CampaignEditor({
  id,
  initial,
  estimate,
  canEdit,
}: {
  id?: string;
  initial: EditorValue;
  /** AI の1回の生成の料金の見込み（円・ドル）。単価がなければ null */
  estimate: { jpy: number; usd: number } | null;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [v, setV] = useState<EditorValue>(initial);
  const [hintsText, setHintsText] = useState(initial.hints.join("\n"));
  const [message, setMessage] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [generating, startGenerate] = useTransition();
  const [saving, startSave] = useTransition();
  const set = <K extends keyof EditorValue>(k: K, val: EditorValue[K]) => setV((p) => ({ ...p, [k]: val }));
  const hints = useMemo(() => hintsText.split("\n").map((h) => h.trim()).filter(Boolean), [hintsText]);
  const problems = useMemo(() => checkContent({ ...v, hints }), [v, hints]);

  const generate = () =>
    startGenerate(async () => {
      setMessage(null);
      const r = await generateMailAction({ theme: v.theme, difficulty: v.difficulty, senderKind: v.senderKind });
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      setV((p) => ({ ...p, senderName: r.draft.senderName, subject: r.draft.subject, body: r.draft.body, source: "ai" }));
      setHintsText(r.draft.hints.join("\n"));
      setMessage({ kind: "info", text: "AI が文面を作りました。送る前に、件名・本文・見分けるポイントを必ず確かめて、必要なら直してください。" });
    });

  const save = () =>
    startSave(async () => {
      setMessage(null);
      const finalHints = hints.length > 0 ? hints : DEFAULT_HINTS[(v.senderKind as SenderKind) ?? "internal"] ?? [];
      const r = await saveCampaignAction({ ...v, hints: finalHints }, id);
      if (!r.ok) return setMessage({ kind: "error", text: r.error });
      if (!id) router.push(`/admin/phishing/${r.id}`);
      else {
        setHintsText(finalHints.join("\n"));
        setMessage({ kind: "info", text: "保存しました。" });
        router.refresh();
      }
    });

  const remove = () =>
    startSave(async () => {
      if (!id) return;
      const r = await deleteCampaignAction(id);
      if (!r.ok) return setMessage({ kind: "error", text: r.error ?? "削除できませんでした" });
      router.push("/admin/phishing");
    });

  const disabled = !canEdit || generating || saving;
  return (
    <section className="flex flex-col gap-5 rounded-md border bg-card p-4 sm:p-6" aria-label="訓練メールの内容">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="訓練の名前（管理用。受講者には見えません）">
          <Input data-testid="phishing-title" value={v.title} maxLength={80} onChange={(e) => set("title", e.target.value)} disabled={disabled} placeholder="例：2026年12月 全社訓練" />
        </Field>
        <Field label="訓練のテーマ" note={`例：${THEME_EXAMPLES.join("・")}`}>
          <Input data-testid="phishing-theme" value={v.theme} maxLength={80} list="phishing-themes" onChange={(e) => set("theme", e.target.value)} disabled={disabled} />
          <datalist id="phishing-themes">
            {THEME_EXAMPLES.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </Field>
        <Field label="難易度">
          <select data-testid="phishing-difficulty" className={selectClass} value={v.difficulty} onChange={(e) => set("difficulty", e.target.value)} disabled={disabled}>
            {DIFFICULTIES.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </select>
        </Field>
        <Field label="装う差出人の種類" note="実在の企業・サービス・機関の名前は使えません">
          <select data-testid="phishing-sender-kind" className={selectClass} value={v.senderKind} onChange={(e) => set("senderKind", e.target.value)} disabled={disabled}>
            {SENDER_KINDS.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </select>
        </Field>
      </div>

      <div className="flex flex-col gap-2 rounded-md border border-dashed p-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" className="gap-1" onClick={generate} data-testid="phishing-ai" disabled={disabled || !v.theme.trim()}>
            {generating ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
            {generating ? "作成中..." : "AI で件名と本文を作る"}
          </Button>
          <span className="text-xs text-muted-foreground" data-testid="phishing-estimate">
            {estimate ? `1回 約 ${estimate.jpy.toFixed(1)} 円（$${estimate.usd.toFixed(3)}）の見込み` : "料金の見込みを出せません（モデルの単価がありません）"}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          AI には、実在の企業名・ブランド・ドメインを使わないこと、情報やお金をだまし取る文面にしないことを指示しています。作った文面はすぐには送られません。
        </p>
      </div>

      <div className="grid gap-4">
        <Field label="差出人の表示名" note={`送るときは「${trainingSenderName(v.senderName || "差出人")}」と表示します（実在の企業名は使えません）。送信元のアドレスは no-reply@e-and-n.co.jp です`}>
          <Input data-testid="phishing-sender-name" value={v.senderName} maxLength={30} onChange={(e) => set("senderName", e.target.value)} disabled={disabled} placeholder="例：情報システム担当" />
        </Field>
        <Field label="件名">
          <Input value={v.subject} maxLength={120} onChange={(e) => set("subject", e.target.value)} disabled={disabled} />
        </Field>
        <Field label="本文" note={`訓練用リンクを入れる位置に「${LINK_PLACEHOLDER}」を1つだけ書いてください。本文の最後には、報告用リンクと下の受付方法の案内を自動で付けます`}>
          <Textarea data-testid="phishing-body" value={v.body} rows={12} maxLength={4000} onChange={(e) => set("body", e.target.value)} disabled={disabled} />
        </Field>
        <Field label="見分けるポイント（1行に1つ・6個まで）" note="リンクを開いた人に、学習ページで見せます。空のときは、差出人の種類に合わせた一般的なポイントを使います">
          <Textarea value={hintsText} rows={4} onChange={(e) => setHintsText(e.target.value)} disabled={disabled} />
        </Field>
        <Field label="報告の受付方法の案内（任意）" note="例：不審なメールは、情報システム担当（内線1234）か社内チャットの「セキュリティ報告」へ">
          <Textarea value={v.reportGuide} rows={2} maxLength={600} onChange={(e) => set("reportGuide", e.target.value)} disabled={disabled} />
        </Field>
      </div>

      {problems.length > 0 && (
        <ul className="list-disc rounded-md border border-warning/40 bg-warning/5 py-2 pr-3 pl-7 text-xs" aria-label="直すところ">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={`whitespace-pre-line text-sm ${message.kind === "error" ? "text-destructive" : "text-success"}`}>
          {message.text}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {id ? (
          <Button type="button" variant="ghost" className="gap-1 text-destructive" onClick={remove} disabled={disabled}>
            <Trash2 className="size-4" />
            下書きを削除
          </Button>
        ) : (
          <span />
        )}
        <Button type="button" onClick={save} disabled={disabled || problems.length > 0} data-testid="phishing-save">
          {saving ? <Loader2 className="size-4 animate-spin" /> : null}
          下書きを保存
        </Button>
      </div>
      {!canEdit && <p className="text-xs text-muted-foreground">閲覧のみの権限では編集できません。</p>}
    </section>
  );
}
