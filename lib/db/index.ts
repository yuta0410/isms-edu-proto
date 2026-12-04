/**
 * アプリ（リクエスト処理）用の DB 接続。
 *
 * - 接続先は DATABASE_URL（Neon のプール接続）のホストに、RLS を無視できない専用ロール
 *   `app_user`（パスワードは APP_DB_PASSWORD）で接続する（./url.ts の方式A）。
 *   所有者ロール・BYPASSRLS を持つロールで接続していたら最初の利用時に停止する。
 * - 業務データへのアクセスは必ず withDbContext() の中で行う。トランザクションの
 *   先頭で set_config(..., true) により「誰が・どのテナントとして」を渡し、
 *   RLS ポリシー（T02）はその値で行を絞り込む。値はトランザクション終了で消える。
 * - マイグレーション・シード（所有者ロール）は scripts/db/* が別の接続で行う。
 */
import "server-only";

import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "./schema";
import { appDatabaseUrl } from "./url";

export type Db = NodePgDatabase<typeof schema>;
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** RLS に渡すリクエストの文脈。未設定の項目は空文字（＝ NULL 扱い）で渡す。 */
export interface DbContext {
  userId?: string | null;
  partnerId?: string | null;
  tenantId?: string | null;
  memberId?: string | null;
}

const globalForDb = globalThis as unknown as { __ismsDb?: Db; __ismsDbChecked?: Promise<void> };

function getDb(): Db {
  if (globalForDb.__ismsDb) return globalForDb.__ismsDb;
  // ビルド時（next build のページ情報収集）には接続情報がないことがあるため、
  // 読み込み時には失敗させず、最初に接続するときにエラーにする。
  let url: string | null = null;
  let reason: unknown = null;
  try {
    url = appDatabaseUrl();
  } catch (e) {
    reason = e;
  }
  const pool = new Pool(url ? { connectionString: url, max: 5 } : { max: 0 });
  if (!url) {
    // pg の Pool はコールバック形式でも connect を呼ぶため、両方の形でエラーを返す
    pool.connect = ((cb?: (err: unknown) => void) => {
      if (cb) {
        queueMicrotask(() => cb(reason));
        return undefined;
      }
      return Promise.reject(reason);
    }) as Pool["connect"];
  }
  globalForDb.__ismsDb = drizzle(pool, { schema });
  return globalForDb.__ismsDb;
}

/**
 * 認証（Better Auth）用。auth スキーマはログイン前に読むため RLS の対象外で、
 * 文脈（set_config）なしで使う。業務データ（public）には使わないこと。
 */
export function getAuthDb(): Db {
  return getDb();
}

/** 接続ロールが RLS を無視できないことを1回だけ確かめる。 */
function assertRestrictedRole(db: Db): Promise<void> {
  globalForDb.__ismsDbChecked ??= (async () => {
    const { rows } = await db.execute<{ role: string; bypass: boolean; owner: boolean }>(sql`
      select current_user as role,
             (r.rolsuper or r.rolbypassrls) as bypass,
             exists (select 1 from pg_tables t
                      where t.schemaname = 'public' and t.tableowner = current_user) as owner
        from pg_roles r where r.rolname = current_user`);
    const row = rows[0];
    if (!row || row.bypass || row.owner) {
      globalForDb.__ismsDbChecked = undefined;
      throw new Error(
        `接続ロール (${row?.role}) は RLS を無視できます。app_user で接続してください`,
      );
    }
  })();
  return globalForDb.__ismsDbChecked;
}

/** 文脈を設定したトランザクションの中で fn を実行する。 */
export async function withDbContext<T>(ctx: DbContext, fn: (tx: DbTx) => Promise<T>): Promise<T> {
  const db = getDb();
  await assertRestrictedRole(db);
  return db.transaction(async (tx) => {
    await tx.execute(sql`
      select set_config('app.user_id',    ${ctx.userId ?? ""},    true),
             set_config('app.partner_id', ${ctx.partnerId ?? ""}, true),
             set_config('app.tenant_id',  ${ctx.tenantId ?? ""},  true),
             set_config('app.member_id',  ${ctx.memberId ?? ""},  true)`);
    return fn(tx);
  });
}
