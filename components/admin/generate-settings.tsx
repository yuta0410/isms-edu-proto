"use client";

import {
  AUDIENCE_OPTIONS,
  type EstimateBasis,
  estimateGeneration,
  type GenerateOptions,
  LENGTH_OPTIONS,
  QUIZ_COUNT_CHOICES,
  rangeText,
} from "@/lib/generate-options";

export type OutputKind = "slides" | "video" | "both";
export const OUTPUT_OPTIONS: { value: OutputKind; label: string }[] = [
  { value: "slides", label: "スライド" },
  { value: "video", label: "動画" },
  { value: "both", label: "スライドと動画" },
];

/** ラジオボタンの1行（選んでいるものを枠で強調） */
function Choices<T extends string | number>({
  name,
  legend,
  options,
  value,
  onChange,
  disabled,
}: {
  name: string;
  legend: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset data-testid={`setting-${name}`}>
      <legend className="mb-2 block text-xs font-medium text-muted-foreground">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={String(o.value)}
            className={`flex cursor-pointer items-center gap-2 rounded-lg border px-4 py-2 text-sm ${
              value === o.value ? "border-primary bg-primary/10 text-foreground" : "border-input text-muted-foreground"
            }`}
          >
            <input
              type="radio"
              name={name}
              value={String(o.value)}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              disabled={disabled}
              className="accent-primary"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * 「教材をつくる」「教材スタジオ」の設定：作るもの・教材の長さ・確認テストの問題数・対象と、生成前の見込み
 * （API の料金・動画の書き出し時間）。会社の管理者と OEM の画面で共通
 */
export function GenerateSettings({
  isOem,
  output,
  onOutputChange,
  outputLocked,
  options,
  onOptionsChange,
  showDeckSettings,
  basis,
  disabled,
}: {
  isOem: boolean;
  output: OutputKind;
  onOutputChange: (v: OutputKind) => void;
  /** 承認した後は作るものを変えない */
  outputLocked?: boolean;
  options: GenerateOptions;
  onOptionsChange: (v: GenerateOptions) => void;
  /** 長さ・問題数・対象を出すか（標準教材への差し込みでは出さない。差し込みは1〜2枚・1〜2問で決まっている） */
  showDeckSettings: boolean;
  /** 見込みの元（読み込み中は null） */
  basis: EstimateBasis | null;
  disabled?: boolean;
}) {
  const est = basis ? estimateGeneration(options, basis) : null;
  const withVideo = output !== "slides";
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Choices name="output" legend="作るもの" options={OUTPUT_OPTIONS} value={output} onChange={onOutputChange} disabled={outputLocked || disabled} />
        <p className="mt-1 text-xs text-muted-foreground">
          {isOem
            ? "どれを選んでも AI の生成は1回分です。スライドの文章とナレーションの台本を1つの版として作り、監修教材ライブラリに下書きとして保存します。動画は「確認済み（監修前）」として承認したときに書き出し、全社共通の動画になります（生成のあとに画面のプレビューでも確認できます）。"
            : "どれを選んでも AI の生成は1回分です。スライドの文章とナレーションの台本を1つの版として作り、動画はその版を承認したあとに書き出します（数分〜十数分）。スライドだけで作った教材も、あとから教材ライブラリの「動画」で動画にできます。"}
        </p>
      </div>

      {showDeckSettings && (
        <div className="flex flex-col gap-4 md:flex-row md:flex-wrap md:gap-8">
          <Choices
            name="length"
            legend="教材の長さ"
            options={LENGTH_OPTIONS.map((o) => ({ value: o.value, label: `${o.label}（${o.slides.min}〜${o.slides.max}枚）` }))}
            value={options.length}
            onChange={(length) => onOptionsChange({ ...options, length })}
            disabled={disabled}
          />
          <Choices
            name="quiz-count"
            legend="確認テストの問題数"
            options={QUIZ_COUNT_CHOICES.map((n) => ({ value: n as number, label: `${n}問` }))}
            value={options.quizCount}
            onChange={(quizCount) => onOptionsChange({ ...options, quizCount })}
            disabled={disabled}
          />
          <Choices
            name="audience"
            legend="対象"
            options={AUDIENCE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            value={options.audience}
            onChange={(audience) => onOptionsChange({ ...options, audience })}
            disabled={disabled}
          />
        </div>
      )}

      {showDeckSettings && (
        <div data-testid="generate-estimate" className="rounded-md border bg-card px-4 py-3 text-xs">
          <p className="mb-1 font-medium text-foreground">見込み（{`${est?.slides.min ?? "-"}〜${est?.slides.max ?? "-"}枚・${options.quizCount}問`}）</p>
          {!est ? (
            <p className="text-muted-foreground">見込みを計算しています…</p>
          ) : (
            <ul className="flex flex-col gap-0.5 text-muted-foreground">
              <li>
                AI の生成（Claude API）：
                {est.apiJpy && est.apiUsd
                  ? `${rangeText(est.apiJpy, "円")}（${rangeText(est.apiUsd, "ドル", 2)}）`
                  : "使うモデルの単価が設定されていないため、計算できません"}
                ／1回。形式が合わず作り直したときは、その分増えます
              </li>
              <li className={withVideo ? "text-foreground" : undefined}>
                動画の書き出し{withVideo ? "" : "（動画にする場合）"}：{rangeText(est.renderMinutes, "分")}（動画の長さ {rangeText(est.videoMinutes, "分")}・書き出しの料金{" "}
                {rangeText({ min: est.renderUsd.min * basis!.usdJpy, max: est.renderUsd.max * basis!.usdJpy }, "円")}）
              </li>
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
