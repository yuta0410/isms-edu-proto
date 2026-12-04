/**
 * 出典（T12）。AI が根拠として挙げてよい公開資料はこの一覧に限る（資料名を作り出させない）。
 * 資料名は発行元の正式名称。版・年・URL は確かなものだけを足す（推測で書かない）。
 * 社内規定の出典（どの規定の何条）は T13 の規定ルールから付く。
 */
import type { SlideSource } from "@/lib/types";

export const PUBLIC_SOURCES = [
  { key: "ipa_10threats", publisher: "IPA", title: "情報セキュリティ10大脅威" },
  { key: "ipa_sme_guideline", publisher: "IPA", title: "中小企業の情報セキュリティ対策ガイドライン" },
  { key: "ipa_5rules", publisher: "IPA", title: "情報セキュリティ5か条" },
  { key: "meti_cyber_mgmt", publisher: "経済産業省・IPA", title: "サイバーセキュリティ経営ガイドライン" },
  { key: "mic_telework", publisher: "総務省", title: "テレワークセキュリティガイドライン" },
  { key: "mic_cloud_settings", publisher: "総務省", title: "クラウドサービス提供・利用における適切な設定のためのガイドライン" },
  { key: "ppc_general", publisher: "個人情報保護委員会", title: "個人情報の保護に関する法律についてのガイドライン（通則編）" },
  { key: "nisc_handbook", publisher: "NISC", title: "インターネットの安全・安心ハンドブック" },
  { key: "jis_q_27001", publisher: "日本産業規格", title: "JIS Q 27001:2023（ISO/IEC 27001:2022）" },
  { key: "jis_q_27002", publisher: "日本産業規格", title: "JIS Q 27002:2024（ISO/IEC 27002:2022）" },
  { key: "jis_q_15001", publisher: "日本産業規格", title: "JIS Q 15001（個人情報保護マネジメントシステム）" },
] as const;

export type PublicSourceKey = (typeof PUBLIC_SOURCES)[number]["key"];

export const PUBLIC_SOURCE_KEYS = PUBLIC_SOURCES.map((s) => s.key) as PublicSourceKey[];

export function publicSource(key: string): SlideSource | null {
  const s = PUBLIC_SOURCES.find((x) => x.key === key);
  return s ? { kind: "public", key: s.key, title: s.publisher.startsWith("日本産業規格") ? s.title : `${s.publisher}「${s.title}」` } : null;
}

export const INSTRUCTION_SOURCE: SlideSource = { kind: "instruction", title: "管理者の追加指示（自社のルール）" };

/** 画面に出す1行（例：IPA「情報セキュリティ10大脅威」／社内規定「情報セキュリティ基本規程」第12条） */
/**
 * 出典の見出し。事例のスライドの事例は架空（よくある手口をもとにした例）なので、
 * 出典は事例そのものではなく手口の説明の根拠であることを示す
 */
export function sourceHeading(section?: string | null): string {
  return section === "incident" ? "出典（手口の説明）" : "出典";
}

export function sourceLabel(s: SlideSource): string {
  if (s.kind === "policy") return `社内規定「${s.title}」${s.clause ? ` ${s.clause}` : ""}`;
  return s.title;
}

/** DB の jsonb（T12 以前の文字列の配列も含む）を出典の配列にする */
export function toSources(v: unknown): SlideSource[] {
  if (!Array.isArray(v)) return [];
  const out: SlideSource[] = [];
  for (const x of v) {
    if (typeof x === "string" && x.trim()) out.push({ kind: "public", key: "", title: x.trim() });
    else if (x && typeof x === "object" && typeof (x as { title?: unknown }).title === "string") {
      const o = x as { kind?: string; key?: string; title: string; clause?: string; policyId?: string; ruleId?: string };
      if (o.kind === "policy") out.push({ kind: "policy", title: o.title, clause: o.clause ?? "", policyId: o.policyId, ruleId: o.ruleId });
      else if (o.kind === "instruction") out.push({ kind: "instruction", title: o.title });
      else out.push({ kind: "public", key: o.key ?? "", title: o.title });
    }
  }
  return out;
}
