"use client";

import { useRef, useState, useTransition } from "react";
import { Download, FileSpreadsheet } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { importCsvAction, previewCsvAction } from "@/app/admin/members/actions";
import { CSV_TEMPLATE, type CsvParseResult } from "@/lib/members/csv";

/** UTF-8 として読めなければ Shift_JIS（Excel の既定の保存形式）として読む */
async function readCsvFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("shift_jis").decode(buf);
  }
}

function downloadTemplate() {
  const blob = new Blob(["\uFEFF" + CSV_TEMPLATE], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "受講者一括登録_見本.csv";
  a.click();
  URL.revokeObjectURL(a.href);
}

/** CSV 一括登録：ファイルを選ぶ → サーバーで確認したプレビュー → エラーがなければ登録 */
export function CsvImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<CsvParseResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doneCount, setDoneCount] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  function reset() {
    setCsv(null);
    setFileName("");
    setPreview(null);
    setError(null);
    setDoneCount(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function onFile(file: File | undefined) {
    reset();
    if (!file) return;
    setFileName(file.name);
    const text = await readCsvFile(file);
    setCsv(text);
    startTransition(async () => {
      const r = await previewCsvAction(text);
      if ("error" in r) setError(r.error);
      else setPreview(r);
    });
  }

  function onImport() {
    if (!csv) return;
    startTransition(async () => {
      const r = await importCsvAction(csv);
      if (r.ok) {
        setDoneCount(r.count ?? 0);
        setPreview(null);
        setCsv(null);
      } else setError(r.error);
    });
  }

  const errorRows = preview?.rows.filter((r) => r.errors.length) ?? [];
  const canImport = !!preview && preview.fileErrors.length === 0 && errorRows.length === 0 && preview.rows.length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          reset();
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="size-4 text-muted-foreground" />
            CSVで一括登録
          </DialogTitle>
          <DialogDescription>
            列は「氏名, メールアドレス, 所属部署, 所属グループ」の順です。グループは「・」区切りで複数指定でき、ないグループは新しく作ります。エラーのある行が1つでもあると登録しません。
          </DialogDescription>
        </DialogHeader>

        {doneCount !== null ? (
          <p role="status" className="rounded-md border border-success/40 bg-success/10 px-4 py-2 text-sm">
            {doneCount} 名を登録しました（状態は「招待中」）。招待メールは配信時に送ります。
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void onFile(e.target.files?.[0])}
              className="text-sm file:mr-2 file:rounded-md file:border file:bg-card file:px-2 file:py-1 file:text-sm"
              aria-label="CSVファイルを選ぶ"
            />
            <Button type="button" variant="ghost" size="sm" className="gap-2" onClick={downloadTemplate}>
              <Download className="size-3.5" />
              見本をダウンロード
            </Button>
          </div>
        )}

        {pending && <p className="text-sm text-muted-foreground">確認しています…</p>}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {preview && (
          <div className="flex flex-col gap-2">
            <p className="text-sm">
              {fileName}：{preview.rows.length} 行のうち <strong>{preview.validCount} 行</strong>を登録できます
              {errorRows.length > 0 && <span className="text-destructive">（エラー {errorRows.length} 行）</span>}
              {preview.newGroups.length > 0 && (
                <span className="text-muted-foreground">。新しく作るグループ：{preview.newGroups.join("、")}</span>
              )}
            </p>
            {preview.fileErrors.map((e) => (
              <p key={e} role="alert" className="text-sm text-destructive">
                {e}
              </p>
            ))}
            <div className="max-h-80 overflow-auto border-y">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-12 text-right">行</TableHead>
                    <TableHead>氏名</TableHead>
                    <TableHead>メールアドレス</TableHead>
                    <TableHead>部署</TableHead>
                    <TableHead>グループ</TableHead>
                    <TableHead>確認結果</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {/* エラーのある行を先に出す */}
                  {[...errorRows, ...preview.rows.filter((r) => !r.errors.length)].map((r) => (
                    <TableRow key={r.line} className={r.errors.length ? "bg-destructive/5" : undefined}>
                      <TableCell className="text-right tabular-nums text-muted-foreground">{r.line}</TableCell>
                      <TableCell>{r.name || "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{r.email ?? "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{r.department ?? "—"}</TableCell>
                      <TableCell>{r.groups.join("・") || "—"}</TableCell>
                      <TableCell className="whitespace-normal">
                        {r.errors.length ? (
                          <span className="text-destructive">{r.errors.join("／")}</span>
                        ) : r.notes.length ? (
                          <span className="text-xs text-muted-foreground">{r.notes.join("／")}</span>
                        ) : (
                          <Badge variant="success">OK</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        <DialogFooter>
          {doneCount !== null ? (
            <Button type="button" onClick={() => (reset(), onClose())}>
              閉じる
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => (reset(), onClose())}>
                キャンセル
              </Button>
              <Button type="button" disabled={!canImport || pending} onClick={onImport}>
                {preview ? `${preview.validCount} 名を登録する` : "登録する"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
