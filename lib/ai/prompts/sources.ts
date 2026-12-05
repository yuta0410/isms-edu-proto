/** 出典のルール（T12）：根拠は決まった公開資料の一覧から選ぶ。資料名を作り出さない */
import { PUBLIC_SOURCES } from "@/lib/sources";

export const SOURCE_RULES = `# 出典（public_sources・from_instruction）
受講者や審査員が「この内容の根拠は？」と確かめられるよう、各スライドに根拠を付ける。
- public_sources：そのスライドの内容の根拠になる公開資料を、次の一覧のキーから選ぶ（一覧にない資料は書けない）
${PUBLIC_SOURCES.map((s) => `  - ${s.key}：${s.publisher}「${s.title}」`).join("\n")}
- 一般ルール（rule）のスライドには、必ず1つ以上付ける。導入・まとめなど根拠の要らないスライドは空でよい
- 内容と関係の薄い資料を、数合わせで付けない（1枚に1〜2個が目安）
- 資料の文章をそのまま書き写さない（要点を自分の言葉で書く）。特に JIS は、規格の文章（管理策の文など）を載せず、番号と名前を根拠として挙げるだけにする
- from_instruction：管理者の追加指示（<admin_instruction>）から作った内容なら true。自社のルール（company_rule）のスライドは必ず true。
  追加指示がないときは常に false
- policy_rules：社内規定のルール（<company_policy> の P1 など）を反映したスライドなら、その番号。画面では規定名と条番号が出典として表示される。
  社内規定がないとき、反映していないときは空。自社のルールのスライドは、from_instruction か policy_rules の少なくとも一方を根拠にする`;
