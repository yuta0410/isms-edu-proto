"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  FolderOpen,
  UploadCloud,
  FileText,
  Presentation,
  Trash2,
  CheckCircle2,
  Loader2,
  Sparkles,
  ShieldCheck,
  Building2,
  Eye,
  Lightbulb,
  ScanSearch,
  Lock,
  UserCheck,
} from "lucide-react";

import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { archivePolicyAction, setPolicySharedAction } from "@/app/admin/materials/actions";
import { PolicyReviewDialog } from "@/components/admin/policy-review-dialog";
import type { PolicyListItem, PolicyStatus } from "@/lib/dal/policies";
import type { Material, MaterialFormat } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

// Seed data — client-provided documents already ingested into the AI knowledge
// base. In production: supabase.from("materials").select(...).
const INITIAL_MATERIALS: Material[] = [
  {
    id: "m1",
    name: "E&N監修_Pマーク審査対策基準.pptx",
    format: "PPTX",
    uploaded_at: "2026-05-20 10:12",
    status: "learned",
  },
  {
    id: "m2",
    name: "JIPDECガイドライン要約.pdf",
    format: "PDF",
    uploaded_at: "2026-05-22 15:48",
    status: "learned",
  },
  {
    id: "m3",
    name: "IPA_情報セキュリティ10大脅威_2026.pdf",
    format: "PDF",
    uploaded_at: "2026-06-01 09:03",
    status: "learned",
  },
];

// Pick a format badge from a filename extension.
function formatFromName(name: string): MaterialFormat {
  return /\.pptx?$/i.test(name) ? "PPTX" : "PDF";
}

function nowStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

/** 社内規定の状態の表示 */
const STATUS_BADGE: Record<PolicyStatus, { label: string; variant: "success" | "warning" | "info" | "destructive" }> = {
  extracting: { label: "解析中", variant: "info" },
  review: { label: "確認待ち", variant: "warning" },
  active: { label: "有効", variant: "success" },
  failed: { label: "解析に失敗", variant: "destructive" },
};

/** PDF の上限（API と同じ 4MB） */
const MAX_PDF_BYTES = 4 * 1024 * 1024;

/**
 * 社内規定・参考資料の表示。規定は app/admin/materials/page.tsx が DAL（RLS つき）から渡す。
 * 規定の登録（PDF → AI がルールを抽出 → 管理者が確認して有効化）は会社の管理者だけ（T13）。
 * OEM は各社が共有を許可した規定の、有効なルールを見るだけ。
 */
export function MaterialsView({ initialPolicies }: { initialPolicies: PolicyListItem[] }) {
  const ws = useWorkspace();
  const { isOem } = ws;
  const router = useRouter();
  // --- General reference materials (existing) ---
  const [materials, setMaterials] = useState<Material[]>(INITIAL_MATERIALS);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // --- 社内規定（見てよい規定だけが RLS で渡ってくる。会社：自社の規定、OEM：共有された規定） ---
  const policies = initialPolicies;
  const [policyFile, setPolicyFile] = useState<File | null>(null);
  const [policyUploading, setPolicyUploading] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [detail, setDetail] = useState<PolicyListItem | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  // 担当コンサルタント（OEM）への共有（初期値 OFF）。押した直後の表示だけ手元で持つ
  const [sharedOverride, setSharedOverride] = useState<Record<string, boolean>>({});
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyNotice, setPolicyNotice] = useState<string | null>(null);
  const isShared = (p: PolicyListItem) => sharedOverride[p.id] ?? p.sharedWithPartner;

  async function toggleShared(id: string, v: boolean) {
    setPolicyError(null);
    setSharedOverride((prev) => ({ ...prev, [id]: v }));
    const { ok } = await setPolicySharedAction(id, v);
    if (!ok) {
      setSharedOverride((prev) => ({ ...prev, [id]: !v }));
      setPolicyError("共有の設定を保存できませんでした（編集の権限がない可能性があります）。");
    }
  }
  const policyInputRef = useRef<HTMLInputElement>(null);

  function pickPolicyFile(f: File | null) {
    setPolicyError(null);
    setPolicyNotice(null);
    if (f && f.size > MAX_PDF_BYTES) {
      setPolicyFile(null);
      setPolicyError("PDF は 4MB までです。ページを分けるか、画像の少ない PDF にしてください。");
      return;
    }
    if (f && !/\.pdf$/i.test(f.name)) {
      setPolicyFile(null);
      setPolicyError("PDF ファイルを選んでください。");
      return;
    }
    setPolicyFile(f);
  }

  function handleUpload() {
    if (!selectedFile) {
      alert("アップロードするファイルを選択してください。");
      return;
    }
    setUploading(true);
    // Prototype: simulate ingestion + embedding latency, then append a row.
    setTimeout(() => {
      const newMaterial: Material = {
        id: `m${Date.now()}`,
        name: selectedFile.name,
        format: formatFromName(selectedFile.name),
        uploaded_at: nowStamp(),
        status: "learned",
      };
      setMaterials((prev) => [newMaterial, ...prev]);
      setUploading(false);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      alert(
        `✅ 「${newMaterial.name}」をアップロードしました。\n` +
          `AIへの学習（ベクトル化）が完了し、スライド生成時に参照されます。`
      );
    }, 1400);
  }

  function handleDelete(id: string) {
    const target = materials.find((m) => m.id === id);
    if (!target) return;
    if (!confirm(`「${target.name}」を学習データから削除しますか？`)) return;
    setMaterials((prev) => prev.filter((m) => m.id !== id));
  }

  // --- 社内規定の登録：PDF を API に送り、AI がルールを抽出する（1〜3分） ---
  async function handlePolicyUpload() {
    if (!policyFile || policyUploading) return;
    setPolicyUploading(true);
    setPolicyError(null);
    setPolicyNotice(null);
    setElapsed(0);
    const t0 = Date.now();
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000);
    try {
      const form = new FormData();
      form.append("file", policyFile);
      const res = await fetch("/api/policies", { method: "POST", body: form });
      const body = (await res.json().catch(() => ({}))) as { id?: string; ruleCount?: number; textTruncated?: boolean; error?: string };
      if (!res.ok || !body.id) {
        setPolicyError(body.error ?? `規定を登録できませんでした（${res.status}）`);
        router.refresh();
        return;
      }
      setPolicyFile(null);
      if (policyInputRef.current) policyInputRef.current.value = "";
      setPolicyNotice(
        `${body.ruleCount ?? 0}件のルールを抽出しました。内容を確認して「確認して有効にする」を押すと、教材の生成に使われます。` +
          (body.textTruncated ? "（本文が長いため、書き起こしは途中までです）" : ""),
      );
      router.refresh();
      setReviewId(body.id);
    } catch {
      setPolicyError("通信に失敗しました。もう一度お試しください。");
    } finally {
      clearInterval(timer);
      setPolicyUploading(false);
    }
  }

  function handleDeletePolicy(p: PolicyListItem) {
    if (!confirm(`「${p.title}」を削除しますか？削除すると教材の生成にも使われなくなります。`)) return;
    setPolicyError(null);
    void archivePolicyAction(p.id).then(({ ok }) => {
      if (ok) router.refresh();
      else setPolicyError("削除できませんでした（編集の権限がない可能性があります）。");
    });
  }

  // ---------------- 一般参考資料（OEMのナレッジベース。テナントには非表示） ----------------
  const generalSection = (
          <div className="flex flex-col gap-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <UploadCloud className="size-5 text-primary" />
                  参考資料のアップロード
                </CardTitle>
                <CardDescription>
                  PPTX / PDF
                  などの資料を登録すると、AIが内容を学習し、スライド生成時の参照元（RAG）として利用します。
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pptx,.ppt,.pdf"
                    onChange={(e) =>
                      setSelectedFile(e.target.files?.[0] ?? null)
                    }
                    disabled={uploading}
                    className="block w-full text-sm text-muted-foreground file:mr-4 file:cursor-pointer file:rounded-lg file:border file:border-input file:bg-muted file:px-4 file:py-1.5 file:text-sm file:font-medium file:text-foreground hover:file:bg-muted/70 disabled:opacity-50"
                  />
                  <Button
                    onClick={handleUpload}
                    disabled={uploading || !selectedFile}
                    className="shrink-0 gap-2"
                  >
                    {uploading ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        AI学習中...
                      </>
                    ) : (
                      <>
                        <UploadCloud className="size-4" />
                        アップロード
                      </>
                    )}
                  </Button>
                </div>
                {selectedFile && !uploading && (
                  <p className="mt-2 text-xs text-muted-foreground">
                    選択中：
                    <span className="font-medium text-foreground">
                      {selectedFile.name}
                    </span>
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Sparkles className="size-4 text-muted-foreground" />
                  登録済み参考資料
                  <Badge variant="muted" className="ml-1">
                    {materials.length} 件
                  </Badge>
                </CardTitle>
                <CardDescription>
                  現在AIが学習している資料の一覧です。スライド生成時に自動で参照されます。
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>資料名</TableHead>
                      <TableHead>ファイル形式</TableHead>
                      <TableHead>アップロード日時</TableHead>
                      <TableHead>ステータス</TableHead>
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {materials.map((m) => {
                      const Icon = m.format === "PPTX" ? Presentation : FileText;
                      return (
                        <TableRow key={m.id}>
                          <TableCell className="font-medium">
                            <span className="flex items-center gap-2">
                              <Icon className="size-4 shrink-0 text-muted-foreground" />
                              {m.name}
                            </span>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{m.format}</Badge>
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {m.uploaded_at}
                          </TableCell>
                          <TableCell>
                            <Badge variant="success">
                              <CheckCircle2 className="size-3" />
                              AI学習完了
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDelete(m.id)}
                              className="gap-1 text-destructive hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="size-4" />
                              削除
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    {materials.length === 0 && (
                      <TableRow>
                        <TableCell
                          colSpan={5}
                          className="py-6 text-center text-muted-foreground"
                        >
                          登録済みの参考資料がありません。上のフォームからアップロードしてください。
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
  );

  // ---------------- 社内規定（ローカルルール） ----------------
  const policySection = (
          <div className="flex flex-col gap-6">
            {!isOem ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheck className="size-5 text-primary" />
                  社内規定PDFの登録
                </CardTitle>
                <CardDescription>
                  自社の社内規定PDFを登録すると、AI が教育に使うルール（規定値と条番号）を抜き出します。
                  抜き出したルールを確認・修正して有効にすると、「教材をつくる」で生成する教材に自社のルールとして反映されます。
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {/* Drag & drop area */}
                <label
                  htmlFor="policy-file"
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    pickPolicyFile(e.dataTransfer.files?.[0] ?? null);
                  }}
                  className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-6 text-center transition-colors ${
                    dragActive
                      ? "border-primary bg-primary/5"
                      : "border-input bg-muted/30 hover:bg-muted/50"
                  } ${policyUploading ? "pointer-events-none opacity-60" : ""}`}
                >
                  <UploadCloud className="size-4 shrink-0 text-muted-foreground" />
                  <p className="text-sm font-medium">
                    社内規定PDFをドラッグ＆ドロップ
                  </p>
                  <p className="text-xs text-muted-foreground">
                    またはクリックしてファイルを選択（PDF・4MB まで）
                  </p>
                  {policyFile && (
                    <span className="mt-1 inline-flex items-center gap-2 rounded-full bg-card px-2 py-1 text-xs ring-1 ring-border">
                      <FileText className="size-3.5 text-destructive" />
                      {policyFile.name}
                    </span>
                  )}
                  <input
                    id="policy-file"
                    ref={policyInputRef}
                    type="file"
                    accept=".pdf,application/pdf"
                    disabled={policyUploading}
                    onChange={(e) => pickPolicyFile(e.target.files?.[0] ?? null)}
                    className="hidden"
                  />
                </label>

                {/* 外部の AI で処理することの表示（T13） */}
                <div className="flex items-start gap-4 rounded-md border border-l-2 border-l-primary px-4 py-4">
                  <Lock className="size-4 shrink-0 text-muted-foreground" />
                  <p className="text-sm leading-relaxed">
                    アップロードした規定は、ルールの抽出のために外部の AI（Anthropic の Claude API）で処理されます。原本ファイルは保存しません。
                  </p>
                </div>

                {policyUploading && (
                  <div className="flex items-center gap-2 rounded-lg border bg-muted/30 p-4 text-sm" aria-live="polite">
                    <ScanSearch className="size-4 animate-pulse text-primary" />
                    <span className="font-medium">AI が規定を読み取り、ルールを抜き出しています…</span>
                    <span className="ml-auto text-xs tabular-nums text-muted-foreground">{elapsed}秒（1〜3分ほどかかります）</span>
                  </div>
                )}
                {policyNotice && !policyUploading && (
                  <p role="status" className="text-sm text-success">
                    {policyNotice}
                  </p>
                )}

                <div className="flex justify-end">
                  <Button
                    onClick={() => void handlePolicyUpload()}
                    disabled={policyUploading || !policyFile}
                    className="gap-2"
                  >
                    {policyUploading ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        解析中...
                      </>
                    ) : (
                      <>
                        <UploadCloud className="size-4" />
                        アップロードしてルールを抽出
                      </>
                    )}
                  </Button>
                </div>
              </CardContent>
            </Card>
            ) : (
              <p className="text-sm text-muted-foreground">
                社内規定の登録と、抽出したルールの確認・有効化は、各社の管理者が行います。ここには各社が共有を許可した規定だけが表示されます。
              </p>
            )}

            {/* Registered policies table */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-muted-foreground" />
                  登録済み社内規定
                  <Badge variant="muted" className="ml-1">
                    {policies.length} 件
                  </Badge>
                </CardTitle>
                <CardDescription>
                  {isOem
                    ? "各社が共有を許可した社内規定です。「詳細」で有効なルールを確認できます。"
                    : "「確認・修正」で抽出したルールを確かめ、有効にしてください。教材の生成に使うのは「有効」の規定だけです。担当コンサルタントへの共有は、規定ごとに許可した場合のみ行われます（初期設定は非公開）。"}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {policyError && (
                  <p role="alert" className="mb-2 text-sm text-destructive">
                    {policyError}
                  </p>
                )}
                <Table>
                  <TableHeader>
                    <TableRow>
                      {isOem && <TableHead>対象企業</TableHead>}
                      <TableHead>規定</TableHead>
                      <TableHead>登録日時</TableHead>
                      <TableHead>状態</TableHead>
                      {!isOem && (
                        <TableHead>
                          <span className="flex items-center gap-2 py-1 leading-tight">
                            <UserCheck className="size-3.5 shrink-0" />
                            <span>
                              担当コンサルタント
                              <br />
                              への閲覧許可
                            </span>
                          </span>
                        </TableHead>
                      )}
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {policies.map((p) => {
                      const badge = STATUS_BADGE[p.status];
                      return (
                      <TableRow key={p.id}>
                        {isOem && (
                          <TableCell className="font-medium">
                            <span className="flex items-center gap-2">
                              <Building2 className="size-4 shrink-0 text-muted-foreground" />
                              {p.company}
                            </span>
                          </TableCell>
                        )}
                        <TableCell>
                          <span className="flex items-start gap-2">
                            <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                            <span className="min-w-0">
                              <span className="block font-medium">{p.title}</span>
                              <span className="block text-xs text-muted-foreground">{p.fileName}</span>
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {p.uploadedAt}
                        </TableCell>
                        <TableCell>
                          <Badge variant={badge.variant}>
                            {p.status === "active" && <CheckCircle2 className="size-3" />}
                            {p.status === "extracting" && <Loader2 className="size-3 animate-spin" />}
                            {badge.label}
                          </Badge>
                          {p.status === "active" && (
                            <span className="ml-2 text-xs text-muted-foreground">{p.activeRules.length}件のルール</span>
                          )}
                          {p.status === "review" && (
                            <span className="ml-2 text-xs text-muted-foreground">{p.pendingCount}件</span>
                          )}
                        </TableCell>
                        {!isOem && (
                          <TableCell>
                            <label className="flex items-center gap-2">
                              <Switch
                                checked={isShared(p)}
                                onCheckedChange={(v) => void toggleShared(p.id, v)}
                                aria-label={`「${p.title}」を担当コンサルタントに共有`}
                              />
                              <span
                                className={`text-xs ${
                                  isShared(p)
                                    ? "font-medium text-primary"
                                    : "text-muted-foreground"
                                }`}
                              >
                                {isShared(p) ? "共有中" : "非公開"}
                              </span>
                            </label>
                          </TableCell>
                        )}
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            {isOem ? (
                              <Button variant="outline" size="sm" onClick={() => setDetail(p)} className="gap-2">
                                <Eye className="size-3.5" />
                                詳細
                              </Button>
                            ) : (
                              (p.status === "review" || p.status === "active") && (
                                <Button variant="outline" size="sm" onClick={() => setReviewId(p.id)} className="gap-2">
                                  <Eye className="size-3.5" />
                                  確認・修正
                                </Button>
                              )
                            )}
                            {!isOem && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDeletePolicy(p)}
                              className="gap-1 text-destructive hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="size-4" />
                              削除
                            </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                      );
                    })}
                    {policies.length === 0 && (
                      <TableRow>
                        <TableCell
                          colSpan={5}
                          className="py-6 text-center text-muted-foreground"
                        >
                          {isOem ? "共有された社内規定はありません。" : "登録済みの社内規定がありません。上のエリアからPDFをアップロードしてください。"}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
  );

  return (
    <div className="min-h-screen">
      {/* Top bar */}
      <header className="flex h-16 items-center gap-4 border-b bg-card px-6">
        <div>
          <h1 className="font-heading text-base font-semibold">
            {isOem ? "ナレッジ・規定管理（AI学習用）" : "社内規定"}
          </h1>
          <p className="text-xs text-muted-foreground">
            {isOem
              ? "監修ナレッジ・各社の社内規定の登録・管理"
              : `${ws.tenant.name} の社内規定（ローカルルール）の登録・管理`}
          </p>
        </div>
      </header>

      <div className="mx-auto max-w-5xl px-6 py-6">
        {/* Consultant guide */}
        <Card className="mb-6 border-l-2 border-l-primary">
          <CardContent className="flex items-start gap-4 py-4">
            <Lightbulb className="size-4 shrink-0 text-muted-foreground" />
            <p className="text-sm leading-relaxed text-foreground/90">
              {isOem ? (
                <>
                  <span className="font-semibold">💡 コンサルタント向けガイド：</span>
                  各社が共有を許可した社内規定と、各社が確認して有効にしたルールを確認できます。
                  社内規定のルールは、その会社の管理者が「教材をつくる」で生成する教材に反映されます。
                </>
              ) : (
                <>
                  <span className="font-semibold">💡 使い方：</span>
                  社内規定PDFを登録 → 抽出されたルールを「確認・修正」で確かめて有効にする → 「教材をつくる」で生成すると、
                  一般論（IPA などの公開資料）より優先して自社のルールが教材に反映され、出典に規定名と条番号が表示されます。
                </>
              )}
            </p>
          </CardContent>
        </Card>

        {isOem ? (
        <Tabs defaultValue="general">
          <TabsList>
            <TabsTrigger value="general" className="gap-2">
              <FolderOpen className="size-3.5" />
              一般参考資料
              <Badge variant="muted" className="ml-1">
                {materials.length}
              </Badge>
            </TabsTrigger>
            <TabsTrigger value="policy" className="gap-2">
              <ShieldCheck className="size-3.5" />
              社内規定（ローカルルール）
              <Badge variant="muted" className="ml-1">
                {policies.length}
              </Badge>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="general" className="mt-6">
            {generalSection}
          </TabsContent>
          <TabsContent value="policy" className="mt-6">
            {policySection}
          </TabsContent>
        </Tabs>
        ) : (
          policySection
        )}
      </div>

      {/* 共有された規定の有効なルール（OEM） */}
      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ScanSearch className="size-4 text-primary" />
              有効な社内規定ルール
            </DialogTitle>
            <DialogDescription>
              {detail?.company}｜{detail?.title}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            {detail?.activeRules.map((r, i) => (
              <div key={i} className="flex items-start gap-2 rounded-md border border-l-2 border-l-primary px-4 py-2 text-sm">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
                <span>
                  <span className="font-medium">{r.category}：</span>
                  <span className="text-muted-foreground">
                    {r.value}
                    {r.articleRef && `（${r.articleRef}）`}
                  </span>
                </span>
              </div>
            ))}
            {detail && detail.activeRules.length === 0 && (
              <p className="text-sm text-muted-foreground">まだ有効にされたルールはありません（会社側で確認中です）。</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* 抽出したルールの確認・修正（会社の管理者） */}
      <PolicyReviewDialog key={reviewId ?? "none"} policyId={reviewId} onOpenChange={(o) => !o && setReviewId(null)} onSaved={() => router.refresh()} />
    </div>
  );
}
