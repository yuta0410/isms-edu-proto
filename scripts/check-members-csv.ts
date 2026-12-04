/** lib/members/csv.ts の確認（npm run check:members-csv） */
import { parseMembersCsv, splitCsv } from "@/lib/members/csv";

let ok = true;
const expect = (name: string, cond: boolean) => {
  ok &&= cond;
  console.log(`${cond ? "OK " : "NG "} ${name}`);
};

expect("引用符・改行入りの値", JSON.stringify(splitCsv('a,"b,c","d\n""e"""\r\nx,y')) === JSON.stringify([["a", "b,c", 'd\n"e"'], ["x", "y"]]));

const csv = `\uFEFF氏名,メールアドレス,所属部署,所属グループ
山田 太郎,T.Yamada@Example.co.jp,営業部,管理職・新入社員
,no-name@example.co.jp,開発部,
佐藤 花子,bad-address,開発部,
鈴木 一郎,t.yamada@example.co.jp,総務部,
田中 次郎,taken@example.co.jp,総務部,
高橋 三郎,,現場,全社員;夜勤
`;
const r = parseMembersCsv(csv, ["taken@example.co.jp"], ["全社員", "新入社員", "管理職"]);
expect("見出しと空行を除いて6行", r.rows.length === 6);
expect("1行目は正常・メールは小文字", r.rows[0].errors.length === 0 && r.rows[0].email === "t.yamada@example.co.jp");
expect("氏名なし", r.rows[1].errors.includes("氏名がありません"));
expect("メール形式", r.rows[2].errors.includes("メールアドレスの形式が正しくありません"));
expect("ファイル内の重複（行番号つき）", r.rows[3].errors[0] === "メールアドレスが 2 行目と重複しています");
expect("登録済み", r.rows[4].errors.includes("このメールアドレスはすでに登録されています"));
expect("メールなしは注記のみ", r.rows[5].errors.length === 0 && r.rows[5].notes.length === 1);
expect("全社員は除き、新しいグループは「夜勤」だけ", JSON.stringify(r.rows[5].groups) === '["夜勤"]' && JSON.stringify(r.newGroups) === '["夜勤"]');
expect("有効な行は2件", r.validCount === 2);

const many = Array.from({ length: 50 }, (_, i) => `受講者${i + 1},user${i + 1}@example.co.jp,部署${i % 5},${i % 10 === 0 ? "管理職" : ""}`).join("\n");
const m = parseMembersCsv(many, [], ["全社員", "管理職"]);
expect("見出しなしの50行がすべて有効", m.validCount === 50 && m.fileErrors.length === 0);
expect("1001行はファイルエラー", parseMembersCsv(Array.from({ length: 1001 }, (_, i) => `a${i},`).join("\n"), [], []).fileErrors.length === 1);

if (!ok) process.exit(1);
console.log("すべて成功");
