import { PUBLIC_SOURCE_NOTE, splitSourceUrls } from "@/lib/sources";

/** 一度に開いて見せる出典の数。これより多いときは「出典を見る」で折りたたむ */
const OPEN_MAX = 3;

/**
 * 動画の下に出す出典（受講画面・管理画面）。スライドと同じ書き方で、URL はリンクにする。
 * 出典が1つもなければ何も出さない
 */
export function VideoSources({
  sources,
  tone = "light",
}: {
  sources: { public: string[]; policy: string[] };
  /** dark：受講画面（暗い背景）、light：管理画面 */
  tone?: "dark" | "light";
}) {
  const all = [...sources.public, ...sources.policy];
  if (all.length === 0) return null;
  const muted = tone === "dark" ? "text-slate-400" : "text-muted-foreground";
  const link =
    tone === "dark"
      ? "text-slate-300 underline underline-offset-2 hover:text-white"
      : "text-primary underline underline-offset-2";
  const list = (
    <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 break-all">
      {all.map((label) => (
        <li key={label}>
          {splitSourceUrls(label).map((p, i) =>
            p.url ? (
              <a
                key={i}
                href={p.url}
                target="_blank"
                rel="noopener noreferrer"
                className={link}
              >
                {p.text}
              </a>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )}
        </li>
      ))}
    </ul>
  );
  const note = sources.public.length > 0 && (
    <p className="mt-1 text-[11px] opacity-80">{PUBLIC_SOURCE_NOTE}</p>
  );
  return (
    <div className={`text-xs ${muted}`} data-testid="video-sources">
      {all.length > OPEN_MAX ? (
        <details>
          <summary className="cursor-pointer select-none font-medium">{`出典を見る（${all.length}件）`}</summary>
          {list}
          {note}
        </details>
      ) : (
        <>
          <p className="font-medium">出典</p>
          {list}
          {note}
        </>
      )}
    </div>
  );
}
