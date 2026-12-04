"use client";

import { useState } from "react";
import { CheckCircle2, FileSearch, XCircle } from "lucide-react";

/**
 * 手元の PDF のハッシュ値（SHA-256）をブラウザの中で計算し、発行時の記録と照合する。ファイルは送信しない
 */
export function PdfHashCheck({ expected }: { expected: string }) {
  const [result, setResult] = useState<{ name: string; sha: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function check(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const sha = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      setResult({ name: file.name, sha });
    } finally {
      setBusy(false);
    }
  }

  const ok = result?.sha === expected;
  return (
    <div className="flex flex-col gap-4">
      <label className="flex cursor-pointer flex-col items-center gap-2 rounded-md border border-dashed bg-muted/30 px-6 py-8 text-center text-sm hover:bg-muted/50">
        <FileSearch className="size-6 text-muted-foreground" />
        <span className="font-medium">照合する PDF を選ぶ</span>
        <span className="text-xs text-muted-foreground">ファイルは送信されません。この画面（ブラウザ）の中で計算します</span>
        <input type="file" accept="application/pdf,.pdf" className="sr-only" onChange={(e) => void check(e.target.files?.[0])} />
      </label>
      {busy && <p className="text-sm text-muted-foreground">計算しています…</p>}
      {result && !busy && (
        <div role="status" className={`rounded-md border p-4 text-sm ${ok ? "border-success/40 bg-success/5" : "border-destructive/40 bg-destructive/5"}`}>
          <p className={`flex items-center gap-2 font-semibold ${ok ? "text-success" : "text-destructive"}`}>
            {ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
            {ok ? "一致しました。発行時から改変されていない PDF です" : "一致しません。発行時の PDF と内容が異なります（改変・別のファイルの可能性）"}
          </p>
          <p className="mt-2 break-all text-xs text-muted-foreground">
            {result.name} のハッシュ値：<span className="font-mono">{result.sha}</span>
          </p>
        </div>
      )}
    </div>
  );
}
