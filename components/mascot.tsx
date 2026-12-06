import Image from "next/image";

import { cn } from "@/lib/utils";

/**
 * キャラクター（マスコット）の画像（public/mascot/*.png、768×768・背景透明）。各画面はこの部品だけを使う。
 * - 飾りなので既定は alt=""（読み上げない）。意味がある場面だけ label に説明文を渡す
 * - キャラクターの名前はまだ決まっていないので、画面に名前は出さない
 * - 証跡 PDF・スライドの書き出し・動画・メールには入れない（画面だけ）
 */
export const MASCOT_POSES = [
  "welcome",
  "goodbye",
  "reading",
  "motivated",
  "quiz-start",
  "correct",
  "incorrect",
  "face-joy",
  "face-angry",
  "face-sad",
  "face-fun",
  "face-surprised",
  "face-thinking",
] as const;
export type MascotPose = (typeof MASCOT_POSES)[number];

const SIZE = { sm: 48, md: 96, lg: 144 } as const;
export type MascotSize = keyof typeof SIZE;

export function Mascot({
  pose,
  size = "md",
  label,
  onDark = false,
  priority = false,
  className,
}: {
  pose: MascotPose;
  size?: MascotSize;
  /** 意味がある場面だけの説明文（なければ飾りとして alt=""） */
  label?: string;
  /** 暗い背景の上に置くとき：輪郭が背景に沈まないよう、うすく明るい縁取りを付ける */
  onDark?: boolean;
  /** ログイン画面など、最初に見える場所 */
  priority?: boolean;
  className?: string;
}) {
  const px = SIZE[size];
  return (
    <Image
      src={`/mascot/${pose}.png`}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      width={px}
      height={px}
      priority={priority}
      data-testid={`mascot-${pose}`}
      className={cn(
        "pointer-events-none shrink-0 select-none",
        onDark && "drop-shadow-[0_0_6px_rgba(255,255,255,0.35)]",
        className,
      )}
    />
  );
}
