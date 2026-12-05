import type { ReactNode } from "react";
import {
  ArrowDown,
  ArrowRight,
  Building2,
  Cloud,
  KeyRound,
  Mail,
  Server,
  Smartphone,
  Usb,
  User,
  Users,
} from "lucide-react";

import { hasPublicSource, PUBLIC_SOURCE_NOTE, sourceHeading, sourceLabel } from "@/lib/sources";
import type { Slide, SlideSource } from "@/lib/types";

/**
 * 受講画面のスライド本文。layout（箇条書き／手順／対比）と visual（図解）を描き分ける。
 * 暗い背景（slate-900）の上に置く前提の配色。
 */
export function SlideBody({ slide }: { slide: Slide }) {
  const Visual = slide.visual ? VISUALS[slide.visual] : undefined;
  return (
    <div className="flex flex-col gap-6">
      {slide.layout === "flow" ? (
        <FlowSteps items={slide.bullets} emphasis={slide.emphasis} />
      ) : slide.layout === "compare" ? (
        <CompareRows items={slide.bullets} emphasis={slide.emphasis} />
      ) : (
        <Bullets items={slide.bullets} emphasis={slide.emphasis} />
      )}
      {Visual && (
        <figure className="rounded-md border border-slate-700 p-4 sm:p-6">
          <Visual />
        </figure>
      )}
      {slide.sources && slide.sources.length > 0 && <SourceList sources={slide.sources} section={slide.section} />}
    </div>
  );
}

/** 出典（T12）。「この内容の根拠は？」に画面で答えられるよう、スライドの下に小さく出す */
function SourceList({ sources, section }: { sources: SlideSource[]; section?: string }) {
  return (
    <div className="border-t border-slate-700/70 pt-3 text-xs leading-relaxed break-words text-slate-400">
      <span className="mr-1 font-medium text-slate-300">{sourceHeading(section)}</span>
      <ul className="inline">
        {sources.map((s, i) => (
          <li key={i} className="inline">
            {i > 0 && <span aria-hidden> ／ </span>}
            <span className={s.kind === "public" ? "" : "text-primary-bright"}>{sourceLabel(s)}</span>
          </li>
        ))}
      </ul>
      {hasPublicSource(sources) && <p className="mt-1 text-[11px] text-slate-500">{PUBLIC_SOURCE_NOTE}</p>}
    </div>
  );
}

/** emphasis の語を太字・明るい色にする */
function Emph({ text, words }: { text: string; words?: string[] }) {
  if (!words?.length) return <>{text}</>;
  const re = new RegExp(
    `(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
    "g"
  );
  return (
    <>
      {text.split(re).map((part, i) =>
        words.includes(part) ? (
          <strong key={i} className="font-semibold text-primary-bright">
            {part}
          </strong>
        ) : (
          part
        )
      )}
    </>
  );
}

function Bullets({ items, emphasis }: { items: string[]; emphasis?: string[] }) {
  return (
    <ul className="flex flex-col gap-4">
      {items.map((b, i) => (
        <li key={i} className="flex items-start gap-2 text-base sm:text-lg">
          <span className="mt-2 size-2 shrink-0 rounded-full bg-primary-bright sm:mt-2.5" />
          <span className="text-slate-200">
            <Emph text={b} words={emphasis} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 手順図：スマホでは縦、広い画面では横に並べる */
function FlowSteps({ items, emphasis }: { items: string[]; emphasis?: string[] }) {
  return (
    <ol className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-stretch">
      {items.map((b, i) => (
        <li key={i} className="flex flex-col items-center gap-2 sm:flex-1 sm:flex-row">
          <div className="flex w-full flex-1 items-start gap-2 rounded-md border border-slate-700 p-4 sm:flex-col">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary-bright text-xs font-semibold text-slate-900">
              {i + 1}
            </span>
            <span className="text-base text-slate-200">
              <Emph text={b} words={emphasis} />
            </span>
          </div>
          {i < items.length - 1 && (
            <>
              <ArrowDown className="size-4 shrink-0 text-slate-500 sm:hidden" />
              <ArrowRight className="hidden size-4 shrink-0 text-slate-500 sm:block" />
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

/** 対比：「ラベル：内容」を2列で並べる（区切りがなければ箇条書きと同じ） */
function CompareRows({ items, emphasis }: { items: string[]; emphasis?: string[] }) {
  return (
    <dl className="divide-y divide-slate-700 border-y border-slate-700">
      {items.map((b, i) => {
        const [label, ...rest] = b.split(/[：:]/);
        const body = rest.join("：");
        return (
          <div key={i} className="grid gap-1 py-2 sm:grid-cols-[10rem_1fr] sm:gap-4">
            <dt className="font-semibold text-primary-bright">{body ? label : ""}</dt>
            <dd className="text-base text-slate-200">
              <Emph text={body || b} words={emphasis} />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// 図解の部品（visual）。キーは動画側（video/src/visuals）と同じ名前にそろえる
// ---------------------------------------------------------------------------

function Node({ icon, label, sub }: { icon: ReactNode; label: string; sub?: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-md border border-slate-600 bg-slate-900 px-2 py-2 text-center">
      <span className="text-primary-bright">{icon}</span>
      <span className="text-sm font-medium text-slate-100">{label}</span>
      {sub && <span className="text-xs text-slate-400">{sub}</span>}
    </div>
  );
}

function Arrow() {
  return (
    <>
      <ArrowDown className="size-4 shrink-0 self-center text-slate-500 sm:hidden" />
      <ArrowRight className="hidden size-4 shrink-0 self-center text-slate-500 sm:block" />
    </>
  );
}

/** 構成図：多要素認証の流れ（パスワード＋スマホの確認でログインできる） */
function MfaFlow() {
  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Node icon={<User className="size-5" />} label="本人" />
        <Arrow />
        <Node icon={<KeyRound className="size-5" />} label="① パスワード" sub="知っているもの" />
        <Arrow />
        <Node icon={<Smartphone className="size-5" />} label="② 確認コード" sub="持っているもの" />
        <Arrow />
        <Node icon={<Server className="size-5" />} label="サービス" sub="両方そろって入れる" />
      </div>
      <figcaption className="mt-4 text-xs text-slate-400">
        パスワードだけが漏れても、② がなければログインされにくい
      </figcaption>
    </>
  );
}

/** 構成図：情報が外に出ていく主な経路 */
function LeakRoutes() {
  const routes = [
    { icon: <Mail className="size-5" />, label: "メール誤送信", sub: "内部要因" },
    { icon: <Usb className="size-5" />, label: "端末・USBの紛失", sub: "内部要因" },
    { icon: <Cloud className="size-5" />, label: "不正アクセス", sub: "外部攻撃" },
    { icon: <Users className="size-5" />, label: "委託先からの流出", sub: "サプライチェーン" },
  ];
  return (
    <>
      <div className="flex flex-col items-center gap-2">
        <Node icon={<Building2 className="size-5" />} label="社内の個人情報" />
        <ArrowDown className="size-4 text-slate-500" />
        <div className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4">
          {routes.map((r) => (
            <Node key={r.label} {...r} />
          ))}
        </div>
      </div>
      <figcaption className="mt-4 text-xs text-slate-400">
        漏えいの多くは内部のうっかり（誤送信・紛失）から起きる
      </figcaption>
    </>
  );
}

const VISUALS: Record<string, () => ReactNode> = {
  mfa_flow: MfaFlow,
  leak_routes: LeakRoutes,
};

/** 図解の部品として使える名前（AI生成のプロンプト・検証で使う） */
export const SLIDE_VISUAL_KEYS = Object.keys(VISUALS);
