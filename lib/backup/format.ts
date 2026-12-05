/**
 * DB のバックアップ（T24）の形式と、書き出し・復元の本体。docs/backup.md
 *
 * 形式：gzip した JSON Lines。
 *   1行目    {"meta": {...}}                                  … 作った日時・マイグレーションの件数・表ごとの件数
 *   2行目〜  {"table":"public.members","rows":[{...}, ...]}   … 表ごとに1行（行は row_to_json の形のまま）
 * 行の値は DB が作った JSON の文字列をそのまま使い、JavaScript で読み直さない（大きな整数の桁が落ちないように）。
 *
 * 入れないもの：ログイン中の状態（auth.sessions・public.learner_sessions）、パスワード設定のリンク
 * （auth.verifications）、回数制限の記録（auth.rate_limits）。復元すると全員がログインし直しになる。
 * 表の構造は入れない（復元先にマイグレーションを先に適用する）。
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { createHash } from "node:crypto";

/** pg の Client と PGlite の両方で使える最小の形 */
export interface Queryable {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

export const EXCLUDED_TABLES = [
  "auth.sessions",
  "auth.verifications",
  "auth.rate_limits",
  "public.learner_sessions",
];

export interface BackupMeta {
  format: 1;
  createdAt: string;
  migrations: { count: number; lastCreatedAt: string | null };
  tables: { name: string; rows: number }[];
  excluded: string[];
}

const one = async <T>(db: Queryable, sql: string, params?: unknown[]) =>
  (await db.query<T>(sql, params)).rows[0];

async function migrationState(db: Queryable) {
  const r = await one<{ count: number; last: string | null }>(
    db,
    "select count(*)::int as count, max(created_at)::text as last from drizzle.__drizzle_migrations",
  );
  return { count: Number(r.count), lastCreatedAt: r.last };
}

async function backupTables(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `select format('%I.%I', schemaname, tablename) as name from pg_tables
      where schemaname in ('public', 'auth') order by schemaname = 'public', tablename`,
  );
  return rows.map((r) => r.name).filter((n) => !EXCLUDED_TABLES.includes(n));
}

/**
 * DB の中身を書き出す。1つの読み取り専用トランザクション（REPEATABLE READ）で読むので、
 * 書き出し中に更新があっても、表どうしの食い違いは起きない。所有者ロール（RLS を通らない）で呼ぶこと。
 */
export async function dumpDatabase(
  db: Queryable,
  now = new Date(),
): Promise<{ meta: BackupMeta; gz: Buffer; sha256: string }> {
  await db.query("begin isolation level repeatable read read only");
  try {
    const tables = await backupTables(db);
    const lines: string[] = [];
    const counted: BackupMeta["tables"] = [];
    for (const name of tables) {
      const r = await one<{ n: number; j: string }>(
        db,
        `select count(*)::int as n, coalesce(json_agg(t), '[]')::text as j from ${name} t`,
      );
      counted.push({ name, rows: Number(r.n) });
      // json_agg は要素の間に改行を入れる。JSON の文字列の中に生の改行は入らないので、改行だけを除けば1行になる
      lines.push(
        `{"table":${JSON.stringify(name)},"rows":${r.j.replace(/\n/g, "")}}`,
      );
    }
    const meta: BackupMeta = {
      format: 1,
      createdAt: now.toISOString(),
      migrations: await migrationState(db),
      tables: counted,
      excluded: EXCLUDED_TABLES,
    };
    await db.query("commit");
    const text = [JSON.stringify({ meta }), ...lines].join("\n") + "\n";
    const gz = gzipSync(Buffer.from(text, "utf8"), { level: 9 });
    return { meta, gz, sha256: createHash("sha256").update(gz).digest("hex") };
  } catch (e) {
    await db.query("rollback").catch(() => undefined);
    throw e;
  }
}

/** バックアップのファイルを読む（表の行は JSON の文字列のまま） */
export function parseBackup(gz: Uint8Array): {
  meta: BackupMeta;
  tables: Map<string, string>;
} {
  const text = gunzipSync(gz).toString("utf8");
  const [head, ...rest] = text.split("\n").filter((l) => l.length > 0);
  const meta = (JSON.parse(head) as { meta: BackupMeta }).meta;
  if (meta?.format !== 1) throw new Error("バックアップの形式が違います");
  const tables = new Map<string, string>();
  for (const line of rest) {
    const m = line.match(/^\{"table":("(?:[^"\\]|\\.)*"),"rows":/);
    if (!m || !line.endsWith("}"))
      throw new Error("バックアップのファイルが壊れています");
    tables.set(
      JSON.parse(m[1]) as string,
      line.slice(m[0].length, line.length - 1),
    );
  }
  for (const t of meta.tables)
    if (!tables.has(t.name))
      throw new Error(`バックアップに ${t.name} がありません`);
  return { meta, tables };
}

/**
 * 外部キーの参照先から先に入れる順番を決める。自分自身への参照と、循環する参照の列は
 * いったん空（null）で入れて、全部入れた後に埋める（courses ⇄ course_versions など）。
 */
async function insertPlan(db: Queryable, names: string[]) {
  const { rows } = await db.query<{
    child: string;
    parent: string;
    cols: string[];
    nullable: boolean;
  }>(
    `select format('%I.%I', cn.nspname, c.relname) as child,
            format('%I.%I', pn.nspname, p.relname) as parent,
            array(select a.attname::text from unnest(k.conkey) as x(n)
                    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = x.n) as cols,
            not exists (select 1 from unnest(k.conkey) as x(n)
                    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = x.n
                   where a.attnotnull) as nullable
       from pg_constraint k
       join pg_class c on c.oid = k.conrelid join pg_namespace cn on cn.oid = c.relnamespace
       join pg_class p on p.oid = k.confrelid join pg_namespace pn on pn.oid = p.relnamespace
      where k.contype = 'f'`,
  );
  const set = new Set(names);
  const edges = rows.filter((r) => set.has(r.child) && set.has(r.parent));
  const deferred = new Map<string, Set<string>>();
  const defer = (t: string, cols: string[]) => {
    const s = deferred.get(t) ?? new Set<string>();
    for (const c of cols) s.add(c);
    deferred.set(t, s);
  };
  let pending = edges.filter((e) => {
    if (e.child !== e.parent) return true;
    defer(e.child, e.cols);
    return false;
  });
  const order: string[] = [];
  const left = new Set(names);
  while (left.size) {
    const ready = [...left].filter(
      (t) => !pending.some((e) => e.child === t && left.has(e.parent)),
    );
    if (ready.length) {
      for (const t of ready.sort()) {
        order.push(t);
        left.delete(t);
      }
      continue;
    }
    // 循環：残りの表への参照の列がすべて空にできる（NOT NULL でない）表を選び、その列を後回しにする
    const blocking = (x: string) =>
      pending.filter((e) => e.child === x && left.has(e.parent));
    const t = [...left]
      .sort()
      .find((x) => blocking(x).every((e) => e.nullable));
    if (!t)
      throw new Error(
        `外部キーの循環を解けません：${[...left].join("、")}（スクリプトを直す）`,
      );
    for (const e of pending)
      if (e.child === t && left.has(e.parent)) defer(t, e.cols);
    pending = pending.filter((e) => !(e.child === t && left.has(e.parent)));
  }
  return { order, deferred };
}

/**
 * バックアップを空の DB に入れる。復元先には先に同じマイグレーションを適用しておく。
 * 1つのトランザクションで行い、rehearse なら最後に取り消す。所有者ロール（RLS を通らない）で呼ぶこと。
 * 保護のトリガー（追記のみ・承認済みの変更禁止など）は、このトランザクションの中だけ外す。
 */
export async function restoreDatabase(
  db: Queryable,
  gz: Uint8Array,
  o: { rehearse: boolean; log?: (s: string) => void },
): Promise<{ restored: Record<string, number> }> {
  const log = o.log ?? (() => undefined);
  const { meta, tables } = parseBackup(gz);
  const target = await migrationState(db);
  if (target.count !== meta.migrations.count)
    throw new Error(
      `マイグレーションの件数が違います（バックアップ ${meta.migrations.count} 件、復元先 ${target.count} 件）。復元先を同じ版にそろえてから行う`,
    );
  const names = meta.tables.map((t) => t.name);
  const existing = new Set(await backupTables(db));
  const missing = names.filter((n) => !existing.has(n));
  if (missing.length)
    throw new Error(`復元先に表がありません：${missing.join("、")}`);
  for (const n of names) {
    const r = await one<{ n: number }>(
      db,
      `select count(*)::int as n from ${n}`,
    );
    if (Number(r.n) > 0)
      throw new Error(
        `復元先の ${n} にデータがあります。空の DB にだけ復元する`,
      );
  }

  const { order, deferred } = await insertPlan(db, names);
  const restored: Record<string, number> = {};
  await db.query("begin");
  try {
    for (const n of names)
      await db.query(`alter table ${n} disable trigger user`);
    for (const n of order) {
      const { rows: cols } = await db.query<{ name: string }>(
        `select format('%I', attname) as name from pg_attribute
          where attrelid = $1::regclass and attnum > 0 and not attisdropped and attgenerated = ''
          order by attnum`,
        [n],
      );
      const later = deferred.get(n) ?? new Set<string>();
      const list = cols.map((c) => c.name).join(", ");
      const select = cols
        .map((c) => (later.has(c.name.replace(/"/g, "")) ? "null" : c.name))
        .join(", ");
      await db.query(
        `insert into ${n} (${list}) overriding system value select ${select} from json_populate_recordset(null::${n}, $1::json)`,
        [tables.get(n)],
      );
    }
    for (const [n, later] of deferred) {
      const sets = [...later].map((c) => `"${c}" = j."${c}"`).join(", ");
      await db.query(
        `update ${n} as t set ${sets} from json_populate_recordset(null::${n}, $1::json) as j where t.id = j.id`,
        [tables.get(n)],
      );
    }
    // 連番（serial・identity）を、入れた値の続きから振るように合わせる
    const { rows: seqs } = await db.query<{
      tbl: string;
      col: string;
      seq: string;
    }>(
      `select format('%I.%I', table_schema, table_name) as tbl, format('%I', column_name) as col,
              pg_get_serial_sequence(format('%I.%I', table_schema, table_name), column_name) as seq
         from information_schema.columns
        where table_schema in ('public', 'auth') and (column_default like 'nextval(%' or is_identity = 'YES')`,
    );
    for (const s of seqs)
      if (s.seq && names.includes(s.tbl))
        await db.query(
          `select setval($1, coalesce((select max(${s.col}) from ${s.tbl}), 0) + 1, false)`,
          [s.seq],
        );
    for (const n of names)
      await db.query(`alter table ${n} enable trigger user`);

    const wrong: string[] = [];
    for (const t of meta.tables) {
      const r = await one<{ n: number }>(
        db,
        `select count(*)::int as n from ${t.name}`,
      );
      restored[t.name] = Number(r.n);
      if (Number(r.n) !== t.rows) wrong.push(`${t.name}（${r.n} / ${t.rows}）`);
    }
    if (wrong.length) throw new Error(`件数が合いません：${wrong.join("、")}`);
    const off = await one<{ n: number }>(
      db,
      "select count(*)::int as n from pg_trigger where not tgisinternal and tgenabled = 'D'",
    );
    if (Number(off.n) > 0) throw new Error("保護のトリガーが戻っていません");

    if (o.rehearse) {
      await db.query("rollback");
      log("リハーサル：復元できることを確かめ、取り消しました");
    } else {
      await db.query("commit");
      log("復元しました");
    }
    return { restored };
  } catch (e) {
    await db.query("rollback").catch(() => undefined);
    throw e;
  }
}
