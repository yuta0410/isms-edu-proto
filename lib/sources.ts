/**
 * 出典（T12）。AI が根拠として挙げてよい公開資料はこの一覧に限る（資料名を作り出させない）。
 * 資料名は発行元の正式名称。版・年・URL は確かなものだけを足す（推測で書かない）。
 * 社内規定の出典（どの規定の何条）は T13 の規定ルールから付く。
 *
 * 表示の書き方は、発行元が求める形に合わせる（確認日 2026-12-06。docs/rights.md）：
 *   ipa  IPA の資料：出典に「IPA・資料名・URL」、手を加えたら「〜を基に作成」（IPA の引用のルール・FAQ）
 *   pdl  省庁の資料（公共データ利用規約 PDL1.0）：「『資料名』（発行元）（URL）を加工して作成」
 *   jis  JIS：規格の番号と名前だけ（規格の文章は許諾なしに載せない。URL も付けない）
 * 画面・PDF・PPTX の表示は、保存した題名ではなく key からこの一覧を引く（資料名を直せば、作成済みの教材の表示も直る）。
 * NISC「インターネットの安全・安心ハンドブック」は「内容を改変しない」が利用の条件のため、2026-12-06 に一覧から外した。
 */
import type { SlideSource } from "@/lib/types";

type CreditStyle = "ipa" | "pdl" | "jis";

export const PUBLIC_SOURCES = [
  { key: "ipa_10threats", publisher: "IPA", title: "情報セキュリティ10大脅威", url: "https://www.ipa.go.jp/security/10threats/10threats2026.html", style: "ipa" },
  { key: "ipa_sme_guideline", publisher: "IPA", title: "中小企業の情報セキュリティ対策ガイドライン", url: "https://www.ipa.go.jp/security/guide/sme/about.html", style: "ipa" },
  // 2026年3月の第4.0版で「5か条」に「バックアップを取ろう!」が加わり「6か条」になった（ガイドラインのページで案内）
  { key: "ipa_6rules", publisher: "IPA", title: "情報セキュリティ6か条", url: "https://www.ipa.go.jp/security/guide/sme/about.html", style: "ipa" },
  { key: "meti_cyber_mgmt", publisher: "経済産業省・IPA", title: "サイバーセキュリティ経営ガイドライン", url: "https://www.meti.go.jp/policy/netsecurity/mng_guide.html", style: "pdl" },
  // 総務省は PDF ではなく紹介のページを案内するよう求めている
  { key: "mic_telework", publisher: "総務省", title: "テレワークセキュリティガイドライン", url: "https://www.soumu.go.jp/main_sosiki/cybersecurity/telework/", style: "pdl" },
  { key: "mic_cloud_settings", publisher: "総務省", title: "クラウドサービス利用・提供における適切な設定のためのガイドライン", url: "https://www.soumu.go.jp/main_content/000843318.pdf", style: "pdl" },
  { key: "ppc_general", publisher: "個人情報保護委員会", title: "個人情報の保護に関する法律についてのガイドライン（通則編）", url: "https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/", style: "pdl" },
  { key: "jis_q_27001", publisher: "日本産業規格", title: "JIS Q 27001:2023（ISO/IEC 27001:2022）", url: null, style: "jis" },
  { key: "jis_q_27002", publisher: "日本産業規格", title: "JIS Q 27002:2024（ISO/IEC 27002:2022）", url: null, style: "jis" },
  { key: "jis_q_15001", publisher: "日本産業規格", title: "JIS Q 15001（個人情報保護マネジメントシステム）", url: null, style: "jis" },
] as const satisfies readonly { key: string; publisher: string; title: string; url: string | null; style: CreditStyle }[];

export type PublicSourceKey = (typeof PUBLIC_SOURCES)[number]["key"];

export const PUBLIC_SOURCE_KEYS = PUBLIC_SOURCES.map((s) => s.key) as PublicSourceKey[];

/** 名前を変えた資料の古い key（作成済みの教材に残っているもの）→ 今の key */
const RENAMED_KEYS: Record<string, PublicSourceKey> = { ipa_5rules: "ipa_6rules" };

function findPublic(key: string) {
  const k = RENAMED_KEYS[key] ?? key;
  return PUBLIC_SOURCES.find((x) => x.key === k) ?? null;
}

/** 資料の短い名前（例：IPA「情報セキュリティ10大脅威」）。編集画面の選択肢などに使う */
function shortName(s: { publisher: string; title: string; style: CreditStyle }): string {
  return s.style === "jis" ? s.title : `${s.publisher}「${s.title}」`;
}

export function publicSource(key: string): SlideSource | null {
  const s = findPublic(key);
  return s ? { kind: "public", key: s.key, title: shortName(s) } : null;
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

/** 出典の短い名前（編集画面・一覧用。URL や「〜を基に作成」は付けない） */
export function sourceName(s: SlideSource): string {
  if (s.kind === "policy") return `社内規定「${s.title}」${s.clause ? ` ${s.clause}` : ""}`;
  if (s.kind === "public") {
    const p = findPublic(s.key);
    if (p) return shortName(p);
  }
  return s.title;
}

/**
 * スライド・PDF・PPTX に出す出典の1件（発行元が求める書き方）。
 * 例：IPA「情報セキュリティ10大脅威」（https://…）を基に作成
 *     「テレワークセキュリティガイドライン」（総務省）（https://…）を加工して作成
 *     JIS Q 27001:2023（ISO/IEC 27001:2022）
 */
export function sourceLabel(s: SlideSource): string {
  if (s.kind !== "public") return sourceName(s);
  const p = findPublic(s.key);
  if (!p) return s.title; // 一覧にない資料（T12 以前の文字列など）は保存した題名のまま
  if (p.style === "jis") return p.title;
  if (p.style === "pdl") return `「${p.title}」（${p.publisher}）（${p.url}）を加工して作成`;
  return `${p.publisher}「${p.title}」（${p.url}）を基に作成`;
}

/** 公開資料を出典に挙げたときの注意書き（IPA の FAQ が求める「AI による要約は不正確な場合がある」旨） */
export const PUBLIC_SOURCE_NOTE =
  "公開資料を出典とする内容は、当社が各資料を基に作成したもので（AI による要約を含みます）、不正確な場合や最新の資料と異なる場合があります。正確な内容は各資料をご確認ください。";

/** 出典に公開資料（一覧にある資料）が含まれるか */
export function hasPublicSource(sources: SlideSource[] | undefined): boolean {
  return (sources ?? []).some((s) => s.kind === "public");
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
      else {
        const p = o.key ? publicSource(o.key) : null; // 名前を変えた資料は今の key と名前に
        out.push(p ?? { kind: "public", key: o.key ?? "", title: o.title });
      }
    }
  }
  return out;
}

/** 教材全体で出典に挙げた公開資料（重複なし・一覧の順）。PDF・PPTX の最後の「出典の一覧」に使う */
export function deckPublicSources(slides: { sources?: SlideSource[] }[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of slides)
    for (const x of s.sources ?? []) {
      if (x.kind !== "public") continue;
      const label = sourceLabel(x);
      if (!seen.has(label)) {
        seen.add(label);
        out.push(label);
      }
    }
  const order = (l: string) => {
    const i = PUBLIC_SOURCES.findIndex((p) => l.includes(p.title));
    return i < 0 ? PUBLIC_SOURCES.length : i;
  };
  return out.sort((a, b) => order(a) - order(b));
}

/**
 * 動画の下に出す出典（その版のスライドに入っている出典をまとめたもの）。
 * public：公開資料（スライドと同じ書き方。重複なし・一覧の順）、policy：社内規定（重複なし・出てきた順）。
 * 管理者の追加指示は出典の一覧には出さない（スライドでだけ示す）
 */
export function deckSourceList(slides: { sources?: SlideSource[] }[]): { public: string[]; policy: string[] } {
  const policy: string[] = [];
  for (const s of slides)
    for (const x of s.sources ?? []) {
      if (x.kind !== "policy") continue;
      const label = sourceLabel(x);
      if (!policy.includes(label)) policy.push(label);
    }
  return { public: deckPublicSources(slides), policy };
}

/** 出典の1行を、文字と URL の部分に分ける（URL はリンクにするため） */
export function splitSourceUrls(label: string): { text: string; url?: string }[] {
  return label
    .split(/(https?:\/\/[^\s）)」]+)/)
    .filter((t) => t !== "")
    .map((t) => (/^https?:\/\//.test(t) ? { text: t, url: t } : { text: t }));
}
