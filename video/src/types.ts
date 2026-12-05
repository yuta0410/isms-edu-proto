// 研修動画の型。教材データ（本線の lib/types.ts の Course / Slide）から作る「動画台本」と、
// ナレーション生成後の「タイムライン」を定義する。
// - lib/types.ts は本線の担当なので変更しない。動画に必要で本線に入れてほしい項目は docs/types-proposal.md に書く
// - キーは snake_case（本線・n8n と合わせる）

/** 本線の lib/types.ts の Slide と同じ形（動画側では読むだけ） */
export type SourceSlide = {
  title: string;
  bullets: string[];
  narration: string;
  /** 提案中の項目（docs/types-proposal.md）。本線に入ったら使う */
  layout?: SlideLayout;
  visual?: string;
  emphasis?: string[];
};

/** 本線の lib/types.ts の Course と同じ形（動画に使う項目だけ） */
export type SourceCourse = {
  id: string;
  title: string;
  description: string;
  estimated_minutes: number;
  keyword: string;
  slides: SourceSlide[];
  quiz: { question: string; options: string[] }[];
  /** 出典の表示（本線の lib/sources.ts の deckPublicSources。例「IPA『…』（URL）を基に作成」）。クレジットの場面に出す */
  public_sources?: string[];
};

/** 本線の constants/local-rules.ts の LocalRule / PolicyProfile と同じ形 */
export type SourceRule = {
  label: string;
  value: string;
  match: string[];
  highlight: string;
};
export type SourcePolicy = {
  id: string;
  file_name: string;
  company: string;
  rules: SourceRule[];
};

/**
 * スライド部品の種類（画面の組み方）。src/slides/Slides.tsx の SLIDE_PARTS と対応する
 * - title：表紙／ agenda：目次／ bullets：箇条書き／ flow：手順の流れ
 * - compare：2つを比べる／ visual：左に箇条書き・右に図解（src/visuals/Visuals.tsx）／ summary：まとめ／ cta：確認テストへの案内／ credits：クレジット
 */
export type SlideLayout =
  | "title"
  | "agenda"
  | "bullets"
  | "flow"
  | "compare"
  | "visual"
  | "summary"
  | "cta"
  | "credits";

/** 場面の役割 */
export type SceneKind = "opening" | "agenda" | "lesson" | "summary" | "quiz_intro" | "credits";

/** 自社規定の強調（「当社ルール」のラベル＋規定の条番号） */
export type PolicyEmphasis = {
  label: string;
  value: string;
  /** 規定の条番号（例：第4条）。規定から読み取れないときは null */
  article: string | null;
  /** 画面に出す文（絵文字は外す） */
  text: string;
  /** 規定ファイル名（出典） */
  source: string;
};

/** ナレーションの1区切り。音声は区切りごとに作り、字幕と画面の動きの基準にする */
export type NarrationSegment = {
  id: string;
  /** 字幕に出す文 */
  text: string;
  /** 音声合成に渡す文（読み替え前。読み替えは pipeline 側で辞書を当てる） */
  speech: string;
  /** この区切りが始まったときに画面に出す項目の番号（箇条書きの何番目か）。なければ null */
  reveal: number | null;
  /** true：この区切りから「当社ルール」の強調を画面に出す */
  show_emphasis: boolean;
};

/** 動画の1場面（スライド1枚に相当） */
export type LessonScene = {
  id: string;
  kind: SceneKind;
  /** 何番目のチャプターに属するか（chapters の index） */
  chapter: number;
  layout: SlideLayout;
  /** スライド部品に渡す内容（文字はすべてここから。映像に焼き込まない） */
  props: Record<string, unknown>;
  segments: NarrationSegment[];
  emphasis: PolicyEmphasis[];
  /** ナレーションがないとき（クレジットなど）の長さ（秒） */
  silent_seconds: number | null;
};

export type Chapter = { index: number; title: string };

/** 動画台本（音声を作る前）。pipeline/script.ts が教材から作る */
export type LessonScript = {
  version: 1;
  course_id: string;
  title: string;
  keyword: string;
  policy_id: string | null;
  policy_company: string | null;
  format: string;
  chapters: Chapter[];
  scenes: LessonScene[];
  quiz_count: number;
  /** 文字数から見積もった長さ（秒）。音声を作ると実際の長さに置き換わる */
  estimated_seconds: number;
};

/** 音声の区切りの、場面の先頭からの時刻（秒） */
export type TimedSegment = {
  id: string;
  /** public/ からの相対パス。音声なし（見積もり）のときは null */
  audio: string | null;
  start: number;
  duration: number;
};

export type TimedScene = {
  id: string;
  start: number;
  duration: number;
  segments: TimedSegment[];
};

export type Caption = {
  scene: number;
  text: string;
  start: number;
  end: number;
  emphasis: string[];
};

export type TimedChapter = Chapter & { start: number; end: number };

export type VoiceInfo = {
  provider: string;
  name: string;
  style: string;
  /** 動画の最後に出すクレジット（例：VOICEVOX:ずんだもん）。不要なら null */
  credit: string | null;
};

/** タイムライン（音声を作った後）。Remotion の Lesson コンポジションはこれだけを読む */
export type LessonTimeline = {
  version: 1;
  /** true：音声なし・文字数から見積もった仮の長さ（Studio での見た目確認用） */
  draft: boolean;
  fps: number;
  width: number;
  height: number;
  total_seconds: number;
  script: LessonScript;
  scenes: TimedScene[];
  captions: Caption[];
  chapters: TimedChapter[];
  voice: VoiceInfo | null;
};
