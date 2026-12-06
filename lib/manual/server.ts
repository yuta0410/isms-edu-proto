/**
 * 操作マニュアルの画面（app/admin/manual・app/learn/manual）がサーバー側で使う部品。
 * 見せてよい章かをここで確かめてから、R2 の動画の期限付きの署名URLを作る（URL を直接開いても、見せない章は 404）。
 */
import "server-only";

import { presignGet, r2Config } from "@/lib/storage/r2";

import { canSeeManual, canViewChapter, chaptersFor, manualObjectKey, visibleRoles, type ManualRole } from "./access";
import data from "./chapters.json";

export interface ManualSection {
  no: string;
  title: string;
  /** 章の動画の中の時刻（秒） */
  t: number;
}
export interface ManualChapter {
  id: string;
  part: string;
  label: string;
  title: string;
  seconds: number;
  sections: ManualSection[];
}

export const MANUAL_CHAPTERS: ManualChapter[] = data.chapters;
/** ナレーションのクレジット（例：VOICEVOX:No.7） */
export const MANUAL_CREDIT: string = data.credit;

/** 署名URLの期限（秒）。研修動画と同じ1時間（章は2分ほど。切れたら画面が取り直す） */
const URL_SEC = 3600;

/** 環境変数 MANUAL_VISIBLE_ROLES から、マニュアルを見せる立場（未設定なら運営だけ） */
export const manualVisibleRoles = () => visibleRoles(process.env.MANUAL_VISIBLE_ROLES);

/** メニューに「操作マニュアル」を出すか */
export const showManualFor = (role: ManualRole) => canSeeManual(role, manualVisibleRoles());

export interface ManualView {
  chapters: ManualChapter[];
  selected: ManualChapter;
  /** 期限付きの署名URL。R2 が設定されていなければ null */
  url: string | null;
  credit: string;
}

/**
 * その立場に見せる章と、選んだ章の動画の URL。
 * 見られない立場・見せない章（URL の ch を書き換えた場合も）は null（画面は 404 にする）
 */
export function manualView(role: ManualRole, requested: string | undefined): ManualView | null {
  const visible = manualVisibleRoles();
  if (!canSeeManual(role, visible)) return null;
  const chapters = chaptersFor(role, MANUAL_CHAPTERS, visible);
  if (chapters.length === 0) return null;
  const selected = requested === undefined ? chapters[0] : chapters.find((c) => c.id === requested);
  if (!selected || !canViewChapter(role, selected.id, visible)) return null;
  const url = r2Config() ? presignGet(manualObjectKey(selected.id), { expiresSec: URL_SEC, contentType: "video/mp4" }) : null;
  return { chapters, selected, url, credit: MANUAL_CREDIT };
}
