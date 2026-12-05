import type { Connection, Env } from "../env";
import { b64url, randomBytes, randomId, sha256hex, timingSafeEqual } from "./util";
import { loadActiveConnection } from "./core";

// 格式：abx_<16 字元 id>_<43 字元 base64url>
export const TOKEN_RE = /^abx_([a-z2-7]{16})_([A-Za-z0-9_-]{43})$/;

export async function newApiToken(): Promise<{ id: string; token: string; hash: string }> {
  const id = randomId(16);
  const token = `abx_${id}_${b64url(randomBytes(32))}`;
  return { id, token, hash: await sha256hex(token) };
}

/** 驗證 abx_ token；格式不對直接回 null，不碰資料庫 */
export async function verifyApiToken(env: Env, token: string): Promise<Connection | null> {
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const row = await env.DB.prepare(`SELECT token_hash FROM connections WHERE id = ? AND kind = 'token'`).bind(m[1])
    .first<{ token_hash: string }>();
  if (!row || !timingSafeEqual(row.token_hash, await sha256hex(token))) return null;
  return loadActiveConnection(env, m[1]);
}

export function bearer(req: Request): string {
  const h = req.headers.get("authorization") || "";
  return /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, "").trim() : "";
}
