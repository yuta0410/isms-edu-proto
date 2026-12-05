// 教材（Course）→ 動画台本（LessonScript）の変換。純粋な関数だけ（ファイル・ネットワークは触らない）
// 場面の並び：表紙 → 目次 → スライドごとの場面 → まとめ → 確認テストへの案内 → クレジット
// Node.js（pipeline/）と Remotion（src/）の両方から読むので、型の消去だけで動く書き方にする（enum などは使わない）
import type {
  Chapter,
  LessonScene,
  LessonScript,
  NarrationSegment,
  PolicyEmphasis,
  SlideLayout,
  SourceCourse,
  SourcePolicy,
  SourceSlide,
} from "../types.ts";

export type FormatConfig = {
  format: string;
  width: number;
  height: number;
  fps: number;
  min_seconds: number;
  max_seconds: number;
  segment_gap_seconds: number;
  scene_lead_seconds: number;
  scene_tail_seconds: number;
  credits_seconds: number;
  chars_per_second_estimate: number;
  render_chunk_frames: number;
};

/** 教材ごと・スライドごとの見せ方と図解の指定（data/layout-overrides.json）。lib/types.ts に layout・visual が入るまでの代わり */
export type SlideOverride = { layout?: SlideLayout; visual?: string };
export type LayoutOverrides = Record<string, Record<string, SlideOverride>>;

const ORDINALS = ["一つ目", "二つ目", "三つ目", "四つ目", "五つ目", "六つ目", "七つ目", "八つ目"];
const KANSUJI = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
const ordinal = (i: number) => ORDINALS[i] ?? `${i + 1}つ目`;
const count = (n: number) => (n <= 10 ? `${KANSUJI[n]}つ` : `${n}個`);

/** 文を「。」「！」「？」で区切る（区切り文字は前の文に残す） */
export const splitSentences = (text: string): string[] =>
  text
    .split(/(?<=[。！？])/)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * 箇条書きの1項目を、読み上げ用の文にする
 * - 「（…）」の補足は「。」で区切って読む
 * - 「・」「/」は読点にする
 */
export const bulletToSpeech = (text: string): string => {
  // 文の途中の補足は読まない（例：「知識（パスワード）」に → 「知識」に）。文末の補足は「。」で区切って読む
  let s = speechText(text).replace(
    /[（(]([^）)]*)[）)]/g,
    (_m, inner: string, at: number, all: string) =>
      at + _m.length >= all.length ? `。${inner}` : "",
  );
  s = s
    .replace(/[・／/]/g, "、")
    .replace(/。+/g, "。")
    .replace(/、+/g, "、");
  s = s.replace(/^[。、]+|[。、]+$/g, "");
  return `${s}。`;
};

/** 読み上げ用の共通の整え：英字だけの補足（例：多要素認証（MFA））は読まない */
export const speechText = (text: string): string =>
  text.replace(/[（(]\s*[A-Za-z0-9]+\s*[）)]/g, "");

/** まとめで振り返る一文：行動の呼びかけを優先し、なければ最初の文 */
export const takeaway = (narration: string): string => {
  const ss = splitSentences(narration);
  const action = ss.filter(
    (s) => /しましょう|ください|徹底|必ず/.test(s) && !/理解しましょう|確認しましょう/.test(s),
  );
  return action.at(-1) ?? ss[0] ?? "";
};

/** 箇条書きの文言から、手順の流れとして見せるかを判断する（layout の指定がないとき） */
export const inferLayout = (slide: SourceSlide): SlideLayout => {
  if (slide.layout) return slide.layout;
  if (/流れ|手順|初動|ステップ|進め方/.test(slide.title)) return "flow";
  return "bullets";
};

/** 社内規定の強調文（絵文字・前置き・出典の括弧を外す） */
export const toEmphasis = (
  rule: SourcePolicy["rules"][number],
  policy: SourcePolicy,
): PolicyEmphasis => {
  const article = rule.highlight.match(/第[0-9０-９一二三四五六七八九十百]+条/)?.[0] ?? null;
  const text = rule.highlight
    .replace(/^[^\p{L}\p{N}【「]+/u, "")
    .replace(/^当社のルール[：:]\s*/, "")
    .replace(/[（(][^）)]*規定[^）)]*[）)]\s*$/, "")
    .trim();
  return { label: rule.label, value: rule.value, article, text, source: policy.file_name };
};

/** 規定のルールを、いちばん関係の深いスライドに1回だけ割り当てる（見出しの一致を重く見る） */
export const assignRules = (
  slides: SourceSlide[],
  policy: SourcePolicy | null,
): PolicyEmphasis[][] => {
  const out: PolicyEmphasis[][] = slides.map(() => []);
  if (!policy) return out;
  for (const rule of policy.rules) {
    let best = -1;
    let bestScore = 0;
    slides.forEach((s, i) => {
      const body = [...s.bullets, s.narration].join("\n");
      const all = `${s.title}
${body}`;
      // 規定の値（例：12文字以上を必須）と同じ言い回しがあるスライドを優先する（2文字ずつの一致数）
      const value = rule.value.replace(/[\s、。（）()・]/g, "");
      let overlap = 0;
      for (let k = 0; k < value.length - 1; k++) if (all.includes(value.slice(k, k + 2))) overlap++;
      const score =
        rule.match.reduce(
          (sum, k) => sum + (s.title.includes(k) ? 3 : 0) + (body.includes(k) ? 1 : 0),
          0,
        ) + overlap;
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    });
    if (best >= 0) out[best].push(toEmphasis(rule, policy));
  }
  return out;
};

/** 強調文の読み上げ（【】を外し、条番号があれば添える） */
const emphasisSpeech = (e: PolicyEmphasis, company: string) => {
  const body = e.text.replace(/[【】]/g, "").replace(/[（(]([^）)]*)[）)]/g, "、$1");
  const rule = body.endsWith("。") ? body : `${body}。`;
  return `ここで、${company}のルールを確認します。${rule}${e.article ? `社内規定の${e.article}に定められています。` : ""}`;
};

const seg = (
  id: string,
  text: string,
  speech = text,
  reveal: number | null = null,
  show_emphasis = false,
): NarrationSegment => ({ id, text, speech, reveal, show_emphasis });

export const buildLessonScript = (opts: {
  course: SourceCourse;
  policy?: SourcePolicy | null;
  format: FormatConfig;
  overrides?: LayoutOverrides;
}): LessonScript => {
  const { course, format } = opts;
  const policy = opts.policy ?? null;
  const company = policy?.company ?? "当社";
  const slides = course.slides;
  const rules = assignRules(slides, policy);
  const scenes: LessonScene[] = [];
  const chapters: Chapter[] = [{ index: 0, title: "はじめに" }];

  // 1. 表紙
  scenes.push({
    id: "opening",
    kind: "opening",
    chapter: 0,
    layout: "title",
    props: {
      kicker: policy ? `${policy.company} 情報セキュリティ研修` : "情報セキュリティ研修",
      title: course.title,
      subtitle: course.description,
    },
    segments: [
      seg("opening-0", `これから「${course.title}」の研修を始めます。`),
      ...splitSentences(course.description).map((s, i) =>
        seg(`opening-${i + 1}`, s, speechText(s)),
      ),
      seg(
        "opening-z",
        `最後に${course.quiz.length}問の確認テストがあります。要点を意識しながらご覧ください。`,
      ),
    ],
    emphasis: [],
    silent_seconds: null,
  });

  // 2. 目次
  scenes.push({
    id: "agenda",
    kind: "agenda",
    chapter: 0,
    layout: "agenda",
    props: { heading: "この研修で学ぶこと", items: slides.map((s) => s.title) },
    segments: [
      seg("agenda-0", `この研修では、次の${count(slides.length)}のテーマを順に学びます。`),
      ...slides.map((s, i) =>
        seg(
          `agenda-${i + 1}`,
          `${ordinal(i)}、${s.title}。`,
          `${ordinal(i)}、${speechText(s.title)}。`,
          i,
        ),
      ),
    ],
    emphasis: [],
    silent_seconds: null,
  });

  // 3. スライドごとの場面：要点を1つずつ出しながら読み、そのあと解説（教材の narration）。最後に自社規定
  slides.forEach((s, i) => {
    const chapter = i + 1;
    chapters.push({ index: chapter, title: s.title });
    const ov = opts.overrides?.[course.id]?.[String(i)];
    const visual = ov?.visual ?? s.visual ?? null;
    const layout: SlideLayout = ov?.layout ?? (visual ? "visual" : inferLayout(s));
    // 手順の内容なら「まず・次に・そして」で読む（図解で見せる場合も）
    const sequential = layout === "flow" || inferLayout(s) === "flow";
    const emphasis = rules[i];
    const segments: NarrationSegment[] = [
      seg(
        `s${i}-intro`,
        `${ordinal(i)}のテーマは「${s.title}」です。`,
        `${ordinal(i)}のテーマは「${speechText(s.title)}」です。`,
        null,
      ),
      ...s.bullets.map((b, k) =>
        seg(
          `s${i}-b${k}`,
          b,
          `${k === 0 ? (sequential ? "まず、" : "ポイントの一つ目、") : sequential ? (k === s.bullets.length - 1 ? "そして、" : "次に、") : `${ordinal(k)}、`}${bulletToSpeech(b)}`,
          k,
        ),
      ),
      ...splitSentences(s.narration).map((t, k) => seg(`s${i}-n${k}`, t, speechText(t))),
      ...emphasis.map((e, k) =>
        seg(
          `s${i}-r${k}`,
          `${company}のルール：${e.text}${e.article ? `（${e.article}）` : ""}`,
          emphasisSpeech(e, company),
          null,
          true,
        ),
      ),
    ];
    scenes.push({
      id: `slide-${i}`,
      kind: "lesson",
      chapter,
      layout,
      props: {
        heading: s.title,
        items: s.bullets,
        chapter_label: `${chapter} / ${slides.length}`,
        visual,
      },
      segments,
      emphasis,
      silent_seconds: null,
    });
  });

  // 4. まとめ（各スライドの最後の一文＝行動の呼びかけ、を振り返る）
  const lastChapter = slides.length + 1;
  chapters.push({ index: lastChapter, title: "まとめ" });
  const allRules = rules.flat();
  scenes.push({
    id: "summary",
    kind: "summary",
    chapter: lastChapter,
    layout: "summary",
    props: {
      heading: "まとめ",
      items: slides.map((s) => s.title),
      rules: allRules.map((e) => ({ label: e.label, value: e.value, article: e.article })),
      company,
    },
    segments: [
      seg("summary-0", "最後に、この研修の要点を振り返ります。"),
      ...slides.map((s, i) => {
        const t = `${s.title}。${takeaway(s.narration)}`;
        return seg(`summary-${i + 1}`, t, speechText(t), i);
      }),
      ...(allRules.length
        ? [
            seg(
              "summary-r",
              `あわせて、${company}のルールも必ず守ってください。`,
              undefined,
              null,
              true,
            ),
          ]
        : []),
    ],
    emphasis: allRules,
    silent_seconds: null,
  });

  // 5. 確認テストへの案内
  scenes.push({
    id: "quiz",
    kind: "quiz_intro",
    chapter: lastChapter,
    layout: "cta",
    props: {
      heading: "確認テストに進みましょう",
      label: `確認テスト 全${course.quiz.length}問`,
      note: "動画で学んだ要点を思い出しながら回答してください",
    },
    segments: [
      seg("quiz-0", "以上で動画は終わりです。"),
      seg("quiz-1", `このあと、全${course.quiz.length}問の確認テストに進んでください。`),
      seg("quiz-2", "動画で学んだ要点を思い出しながら回答しましょう。"),
    ],
    emphasis: [],
    silent_seconds: null,
  });

  // 6. クレジット（ナレーションなし。文言はタイムラインの voice から出す）
  scenes.push({
    id: "credits",
    kind: "credits",
    chapter: lastChapter,
    layout: "credits",
    props: { title: course.title, sources: course.public_sources ?? [] },
    segments: [],
    emphasis: [],
    silent_seconds: format.credits_seconds,
  });

  const script: LessonScript = {
    version: 1,
    course_id: course.id,
    title: course.title,
    keyword: course.keyword,
    policy_id: policy?.id ?? null,
    policy_company: policy?.company ?? null,
    format: format.format,
    chapters,
    scenes,
    quiz_count: course.quiz.length,
    estimated_seconds: 0,
  };
  script.estimated_seconds = estimateSeconds(script, format);
  return script;
};

/** 文字数から1区切りの長さを見積もる（秒） */
export const estimateSegmentSeconds = (speech: string, format: FormatConfig) =>
  Math.max(0.8, speech.replace(/[、。！？「」\s]/g, "").length / format.chars_per_second_estimate);

export const estimateSeconds = (script: LessonScript, format: FormatConfig) =>
  Math.round(
    script.scenes.reduce((sum, sc) => {
      if (sc.silent_seconds != null) return sum + sc.silent_seconds;
      const speech = sc.segments.reduce((a, s) => a + estimateSegmentSeconds(s.speech, format), 0);
      return (
        sum +
        format.scene_lead_seconds +
        speech +
        format.segment_gap_seconds * Math.max(0, sc.segments.length - 1) +
        format.scene_tail_seconds
      );
    }, 0),
  );
