import { Mascot } from "@/components/mascot";
import { cn } from "@/lib/utils";

/** データが0件のときの表示（文言の横に考えている顔のキャラクター。キャラクターは飾り） */
export function EmptyState({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-center gap-3 text-sm text-muted-foreground", className)} data-testid="empty-state">
      <Mascot pose="face-thinking" size="sm" />
      <p>{children}</p>
    </div>
  );
}
