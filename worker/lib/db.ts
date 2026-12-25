// 檢查和寫入放在同一個交易裡
import type { Env } from "../env";

/** SQL 條件和它的參數（依序對應條件裡的 ?） */
export type Cond = [sql: string, ...binds: unknown[]];

/**
 * 條件成立才寫入的 batch；不成立就整批都不寫，回傳 null。
 * 先查好再寫不行：查和寫之間，別的請求可能剛好撤銷、停用或改了設定。
 * 條件不成立時，第一個敘述會違反 counters.key 的 NOT NULL，D1 就把整個 batch 退回。
 */
export async function batchIf(env: Env, [cond, ...binds]: Cond, stmts: D1PreparedStatement[]): Promise<D1Result[] | null> {
  const guard = env.DB.prepare(`INSERT INTO counters (key, window, count) SELECT NULL, 0, 0 WHERE (${cond}) IS NOT TRUE`).bind(...binds);
  try {
    return (await env.DB.batch([guard, ...stmts])).slice(1);
  } catch (e) {
    if (/NOT NULL constraint failed: counters\.key/.test((e as Error).message)) return null;
    throw e;
  }
}

/** 讀最新 migration 加的東西，少了就會出錯：/healthz 用它判斷資料庫跟不跟得上程式。加 migration 時要跟著改 */
export const SCHEMA_PROBE = `SELECT (SELECT recovery_notice_at FROM users LIMIT 1) AS a,
  (SELECT id FROM connections INDEXED BY connections_one_oauth WHERE kind = 'oauth' AND revoked_at IS NULL LIMIT 1) AS b`;
