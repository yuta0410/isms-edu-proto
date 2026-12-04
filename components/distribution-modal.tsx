"use client";

import { TenantDeliveryModal } from "@/components/distribution/tenant-delivery-modal";
import { useWorkspace } from "@/lib/workspace";

/**
 * 配信設定。会社の管理者は DB に配信を作り、受講者ごとの受講リンク付きメールを送る（T07）。
 * OEM は配信しない（全社の配信状況を見るだけ。代行が必要なら、その会社の管理者の所属を付与する）。
 * courseSlug がない（AI生成直後で、まだ教材ライブラリに保存していない）ときは配信できない。
 */
export function DistributionModal({
  open,
  onOpenChange,
  courseTitle,
  courseSlug,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  courseTitle: string;
  courseSlug?: string | null;
}) {
  const { isOem } = useWorkspace();
  if (isOem) return null;
  return <TenantDeliveryModal open={open} onOpenChange={onOpenChange} courseTitle={courseTitle} courseSlug={courseSlug ?? null} />;
}
