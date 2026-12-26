// 執行個體設定：網址（ORIGIN / RP_ID）與存在 instance 表的值。
// 網址優先順序：環境變數 ORIGIN → 首次設定時記下的網址 → 這次請求的網址（只有還沒設定時）
import type { Env } from "../env";
import { now } from "./util";

const cache = new Map<string, { value: string | null; at: number }>();
const TTL = 60_000;

export async function getInstance(env: Env, key: string): Promise<string | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const row = await env.DB.prepare(`SELECT value FROM instance WHERE key = ?`).bind(key).first<{ value: string }>()
    .catch(() => undefined); // 還沒跑 0003 migration 的舊資料庫，或暫時讀不到：不要記住
  if (row !== undefined) cache.set(key, { value: row?.value ?? null, at: Date.now() });
  return row?.value ?? null;
}

export async function setInstance(env: Env, key: string, value: string) {
  await env.DB.prepare(`INSERT INTO instance (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(key, value, now()).run();
  cache.set(key, { value, at: Date.now() });
}

/** 只在 key 還不存在時寫入，回傳是否寫成功（當作一次性的鎖） */
export async function claimInstance(env: Env, key: string, value: string): Promise<boolean> {
  const r = await env.DB.prepare(`INSERT OR IGNORE INTO instance (key, value, updated_at) VALUES (?, ?, ?)`).bind(key, value, now()).run();
  if (r.meta.changes === 1) cache.set(key, { value, at: Date.now() });
  return r.meta.changes === 1;
}

/** 回傳帶有正確 ORIGIN / RP_ID 的 env；ORIGIN_PINNED 表示網址已經確定 */
export async function withConfig(env: Env, req: Request): Promise<Env> {
  const stored = env.ORIGIN ? null : await getInstance(env, "origin");
  const origin = new URL(env.ORIGIN || stored || req.url).origin;
  return {
    ...env, ORIGIN: origin, RP_ID: env.RP_ID || new URL(origin).hostname,
    RP_NAME: env.RP_NAME || "AgentOTP", ORIGIN_PINNED: !!(env.ORIGIN || stored),
  };
}

/** 網址確定後，其他網址（例如 workers.dev 的版本預覽網址）一律導回正式網址；Passkey 只認一個網域 */
export function wrongHost(env: Env, req: Request): Response | null {
  if (!env.ORIGIN_PINNED) return null;
  const url = new URL(req.url);
  if (url.origin === env.ORIGIN) return null;
  if (req.method === "GET" || req.method === "HEAD") {
    return Response.redirect(env.ORIGIN + url.pathname + url.search, 308);
  }
  return new Response(JSON.stringify({ error: "wrong_host", message: `Use ${env.ORIGIN}` }), {
    status: 421, headers: { "content-type": "application/json" },
  });
}
