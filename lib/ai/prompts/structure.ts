/** 構成テンプレート：スライドの流れと分量、クイズの作り方（T10。値は lib/deck-rules.ts と共通） */
import { QUIZ_CATEGORIES, SECTIONS, TEXT_LIMITS } from "@/lib/deck-rules";

const L = TEXT_LIMITS;

/** 固定の指示（キャッシュする）。枚数・問題数・対象は依頼ごとに <deck_settings> で渡す（lib/ai/prompts/index.ts） */
export const STRUCTURE_RULES = `# 構成（必ずこの順番。各スライドの section に役割を入れる）
スライドの合計枚数と各部の枚数は、依頼の <deck_settings> に書いた数を必ず守る。
スライドは slides の s01 から順に、次の順番で並べる。
${SECTIONS.map((s, i) => `${i + 1}. ${s.key}（${s.label}）`).join("\n")}

各部の中身：
- intro：このテーマが、なぜ受講者の毎日の業務に関係するか
- incident：社員の行動がきっかけで起きる典型的なインシデントの例。架空の例なので「よくある手口をもとにした例です」のように断り、何をして、何が起きたかを書く。
  出典は事例そのものの根拠ではなく、手口や被害の説明の根拠として付ける
- risk：情報・会社・取引先・本人にどんな影響があるか
- rule：IPA などの公的なガイドラインに沿った、誰にでも当てはまる具体的な行動（「〜する」「〜しない」）
- company_rule：自社のルール。管理者の追加指示（<admin_instruction>）があるときは必ず作る。社内規定（<company_policy>）だけがあるときは、
  テーマに関係するルールがあれば作る。内容をそのまま守るべきルールとして示し、一般ルールより優先することを伝える。
  社内規定のルールを示すときは、規定値をそのまま使い、ナレーションで「社内規定の第○条で定めています」のように根拠に触れる。
  追加指示も社内規定もないときは company_rule のスライドを作らない（自社のルールを作り出さない）
- summary：明日から気をつけることを3つ

# 文字量（必ず守る。超えると作り直しになる）
- title：${L.titleChars} 字以内
- bullets（要点）：${L.bullets.min}〜${L.bullets.max} 個、1つ ${L.bulletChars} 字以内。体言止めか短い文で、説明はナレーションに回す
- emphasis：要点の中で特に強調する語を 0〜3 個（要点の文字列にそのまま含まれる語）
- layout：普通は bullets。手順を示すときは flow（要点を順番に並べる）、悪い例と良い例を比べるときは compare（要点を「〜しない：〜する」の形にする）
- narration（読み上げ原稿）：1枚 ${L.narration.target[0]}〜${L.narration.target[1]} 字。スライドの要点を、話し言葉で具体例を添えて補う
- estimated_minutes：スライドとクイズを合わせた受講時間の目安（分）

# 確認テスト（quiz）
- 問題数は <deck_settings> の数ちょうど。quiz の q01 から順に入れる。スライドで扱った内容から出題する
- spare_quiz（予備の問題）：<deck_settings> の数だけ、quiz と同じ作り方で、quiz と重複しない問題を入れる
- 知識の暗記ではなく「この場面でどうする？」という具体的な場面設定の問題を中心にする
- 選択肢は4つ。誤答も「ありがちだが誤り」なもの（現場でやってしまいがちな行動）にし、明らかに不自然な選択肢は避ける
- 正解の位置（answer_index）は問題ごとにばらつかせる
- explanation：正解の理由を短く
- option_explanations：選択肢ごとに、なぜ正しいか・なぜ誤りかを1〜2文で（options と同じ順番・同じ数）。
  受講者が誤答を選んだときに、その選択肢の解説だけが表示されるので、正解の選択肢を名指しせずに、考え方が分かるように書く
- category：問題の内容に最も近いものを1つ選ぶ（${QUIZ_CATEGORIES.map((c) => `${c.key}＝${c.label}`).join("、")}）`;
