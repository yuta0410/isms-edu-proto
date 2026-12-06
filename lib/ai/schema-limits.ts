/**
 * 構造化出力（output_config.format の JSON スキーマ）が Claude API の制限に合うかを、送る前に確かめる（自動テストで使う）。
 * 制限（claude-api の資料「JSON Schema Limitations」）：
 *   - 使えない：数の制約（minimum・maximum・multipleOf）、文字列の長さ（minLength・maxLength）、
 *     配列の複雑な制約（maxItems・uniqueItems、minItems は 0 か 1 だけ）、再帰、additionalProperties が false 以外
 *   - 任意の項目（required にない項目）は全体で 24 個まで
 * 文法の大きさ：形が大きいと「The compiled grammar is too large」で 400 になる（2026-12-06 本番。
 *   スライド12枚・問題10問を名前つきの項目で並べた形は 約 20,800 文字・オブジェクト 25 個で断られた。配列の形は 約 3,000 文字・4 個で通る）。
 *   はっきりした上限は公開されていないので、通った形の約2倍（8,000 文字・オブジェクト 8 個）を目安の上限にする
 */
export const SCHEMA_GUIDE = { maxChars: 8000, maxObjects: 8, maxOptional: 24 };

const UNSUPPORTED = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "maxItems", "uniqueItems", "minProperties", "maxProperties"];

export function structuredOutputProblems(schema: unknown): string[] {
  const p: string[] = [];
  let objects = 0;
  let optional = 0;
  const walk = (x: unknown, path: string) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) return x.forEach((y, i) => walk(y, `${path}[${i}]`));
    const o = x as Record<string, unknown>;
    for (const k of UNSUPPORTED) if (k in o) p.push(`${path}：${k} は構造化出力で使えません`);
    if (typeof o.minItems === "number" && o.minItems > 1) p.push(`${path}：minItems は 0 か 1 だけです`);
    if ("$ref" in o && typeof o.$ref === "string" && o.$ref === "#") p.push(`${path}：再帰する形は使えません`);
    if (o.type === "object") {
      objects++;
      if (o.additionalProperties !== false) p.push(`${path}：additionalProperties: false が必要です`);
      const props = o.properties && typeof o.properties === "object" ? Object.keys(o.properties) : [];
      const req = Array.isArray(o.required) ? o.required : [];
      optional += props.filter((k) => !req.includes(k)).length;
    }
    for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
  };
  walk(schema, "");
  const chars = JSON.stringify(schema).length;
  if (optional > SCHEMA_GUIDE.maxOptional) p.push(`任意の項目が ${optional} 個あります（${SCHEMA_GUIDE.maxOptional} 個まで）`);
  if (objects > SCHEMA_GUIDE.maxObjects) p.push(`オブジェクトの形が ${objects} 個あります（文法が大きすぎて断られるおそれ。目安 ${SCHEMA_GUIDE.maxObjects} 個まで）`);
  if (chars > SCHEMA_GUIDE.maxChars) p.push(`形が ${chars} 文字あります（文法が大きすぎて断られるおそれ。目安 ${SCHEMA_GUIDE.maxChars} 文字まで）`);
  return p;
}
