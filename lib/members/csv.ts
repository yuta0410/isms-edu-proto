/**
 * 受講者 CSV の読み取りと検証（画面のプレビューとサーバーの再確認で同じものを使う）。
 *
 * 列：氏名, メールアドレス, 所属部署, 所属グループ（1行目が見出しなら読み飛ばす）
 * - 所属グループは「・」「、」「;」「|」区切りで複数可。「全社員」は全員に自動で付く
 * - メールアドレスは空でもよい（メールを持たない職員）。その場合は招待メールを送れない
 * - Excel で保存した CSV（UTF-8 BOM 付き）にも対応。Shift_JIS は画面側で読み込み時に変換する
 */
export const MAX_IMPORT_ROWS = 1000;
export const ALL_GROUP = "全社員";

export interface CsvMemberRow {
  /** CSV 上の行番号（1始まり。見出しを含む） */
  line: number;
  name: string;
  email: string | null;
  department: string | null;
  /** 追加グループ（全社員は含めない） */
  groups: string[];
  errors: string[];
  notes: string[];
}

export interface CsvParseResult {
  rows: CsvMemberRow[];
  /** 今回の取り込みで新しく作られるグループ */
  newGroups: string[];
  /** ファイル全体の問題（行数オーバーなど） */
  fileErrors: string[];
  validCount: number;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const GROUP_SEP = /[・、;|；｜]/;

/** RFC 4180 程度の CSV 分割（ダブルクォート・改行入りの値に対応） */
export function splitCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const isHeader = (cells: string[]) => /氏名|名前|name/i.test(cells[0] ?? "") && /メール|mail/i.test(cells[1] ?? "");

/**
 * CSV を読み、行ごとにエラーを付けて返す。
 * @param existingEmails すでに登録されているメール（小文字）
 * @param existingGroups すでにあるグループ名
 */
export function parseMembersCsv(
  text: string,
  existingEmails: Iterable<string>,
  existingGroups: Iterable<string>,
): CsvParseResult {
  const registered = new Set([...existingEmails].map((e) => e.toLowerCase()));
  const groups = new Set(existingGroups);
  const seen = new Map<string, number>();
  const newGroups = new Set<string>();
  const fileErrors: string[] = [];

  const raw = splitCsv(text).map((cells, i) => ({ cells: cells.map((c) => c.trim()), line: i + 1 }));
  const body = raw.filter((r, i) => !(i === 0 && isHeader(r.cells))).filter((r) => r.cells.some((c) => c !== ""));
  if (body.length === 0) fileErrors.push("取り込む行がありません。");
  if (body.length > MAX_IMPORT_ROWS) fileErrors.push(`一度に取り込めるのは ${MAX_IMPORT_ROWS} 行までです（${body.length} 行）。`);

  const rows = body.slice(0, MAX_IMPORT_ROWS).map(({ cells, line }): CsvMemberRow => {
    const [name = "", emailRaw = "", dept = "", groupRaw = ""] = cells;
    const errors: string[] = [];
    const notes: string[] = [];
    if (cells.length > 4 && cells.slice(4).some((c) => c !== "")) notes.push("5列目以降は読み飛ばしました");
    if (!name) errors.push("氏名がありません");
    else if (name.length > 100) errors.push("氏名が長すぎます（100文字まで）");

    const email = emailRaw ? emailRaw.toLowerCase() : null;
    if (email) {
      if (!EMAIL.test(email)) errors.push("メールアドレスの形式が正しくありません");
      else if (registered.has(email)) errors.push("このメールアドレスはすでに登録されています");
      else if (seen.has(email)) errors.push(`メールアドレスが ${seen.get(email)} 行目と重複しています`);
      else seen.set(email, line);
    } else notes.push("メールアドレスがないため、招待メールは送れません");

    const memberGroups = [
      ...new Set(
        groupRaw
          .split(GROUP_SEP)
          .map((g) => g.trim())
          .filter((g) => g && g !== ALL_GROUP),
      ),
    ];
    for (const g of memberGroups) {
      if (g.length > 50) errors.push(`グループ名「${g.slice(0, 10)}…」が長すぎます（50文字まで）`);
      else if (!groups.has(g)) newGroups.add(g);
    }
    return { line, name, email, department: dept || null, groups: memberGroups, errors, notes };
  });

  return {
    rows,
    newGroups: [...newGroups],
    fileErrors,
    validCount: rows.filter((r) => r.errors.length === 0).length,
  };
}

/** 取り込み用の見本（画面からダウンロードできる） */
export const CSV_TEMPLATE = `氏名,メールアドレス,所属部署,所属グループ
山田 太郎,t.yamada@example.co.jp,営業部,管理職
佐藤 花子,h.sato@example.co.jp,開発部,新入社員
`;

export interface MemberInput {
  name: string;
  email: string;
  department: string;
  groups: string[];
}

/** 1人分の入力を確かめる（個別の追加・編集）。CSV と同じ基準 */
export function validateMemberInput(
  input: MemberInput,
  existingEmails: Iterable<string>,
): { value: Omit<CsvMemberRow, "line" | "notes">; errors: string[] } {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase() || null;
  const errors: string[] = [];
  if (!name) errors.push("氏名を入力してください");
  else if (name.length > 100) errors.push("氏名が長すぎます（100文字まで）");
  if (email && !EMAIL.test(email)) errors.push("メールアドレスの形式が正しくありません");
  else if (email && new Set([...existingEmails].map((e) => e.toLowerCase())).has(email)) {
    errors.push("このメールアドレスはすでに登録されています");
  }
  const groups = [...new Set(input.groups.map((g) => g.trim()).filter((g) => g && g !== ALL_GROUP))];
  if (groups.some((g) => g.length > 50)) errors.push("グループ名は50文字までです");
  return { value: { name, email, department: input.department.trim() || null, groups, errors }, errors };
}
