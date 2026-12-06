// Session cookie、CSRF、重新驗證（sudo）
import type { Context, MiddlewareHandler } from "hono";
import type { Env, User } from "../env";
import { HttpError, b64url, clientIp, now, randomBytes, sha256hex, userAgent } from "../lib/util";

export const COOKIE = "__Host-abx_s";
const IDLE = 7 * 86400;
const ABSOLUTE = 30 * 86400;
export const SUDO_WINDOW = 300;

export type AppEnv = { Bindings: Env; Variables: { user: User; sessionHash: string; reauthAt: number | null } };

function readCookie(c: Context, name: string): string | null {
  const raw = c.req.header("cookie") || "";
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}

/** credId：這次登入用的 Passkey；移除那把 Passkey 時會一併登出這個工作階段 */
export async function createSession(c: Context<AppEnv>, userId: string, credId: string, sudo = true) {
  const token = b64url(randomBytes(32));
  const t = now();
  await c.env.DB.prepare(
    `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, reauth_at, ip, ua, cred_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(await sha256hex(token), userId, t, t, t + ABSOLUTE, sudo ? t : null, clientIp(c.req.raw), userAgent(c.req.raw), credId).run();
  c.header("set-cookie", `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${ABSOLUTE}`);
}

export function clearSessionCookie(c: Context) {
  c.header("set-cookie", `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
}

export async function loadSession(c: Context<AppEnv>): Promise<boolean> {
  const token = readCookie(c, COOKIE);
  if (!token || token.length > 100) return false;
  const hash = await sha256hex(token);
  const row = await c.env.DB.prepare(
    `SELECT s.user_id, s.last_seen_at, s.expires_at, s.reauth_at, s.revoked_at, u.display_name, u.role, u.disabled_at, u.locale
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`,
  ).bind(hash).first<{
    user_id: string; last_seen_at: number; expires_at: number; reauth_at: number | null; revoked_at: number | null;
    display_name: string; role: "admin" | "user"; disabled_at: number | null; locale: string | null;
  }>();
  const t = now();
  if (!row || row.revoked_at || row.disabled_at || row.expires_at < t || t - row.last_seen_at > IDLE) return false;
  if (t - row.last_seen_at > 300) {
    await c.env.DB.prepare(`UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?`).bind(t, hash).run();
  }
  c.set("user", { id: row.user_id, display_name: row.display_name, role: row.role, locale: row.locale });
  c.set("sessionHash", hash);
  c.set("reauthAt", row.reauth_at);
  return true;
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!(await loadSession(c))) throw new HttpError(401, "Sign in required", "unauthenticated");
  await next();
};

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("user").role !== "admin") throw new HttpError(403, "Admins only", "forbidden");
  await next();
};

/** 5 分鐘內用 Passkey 重新驗證過 */
export function hasSudo(c: Context<AppEnv>): boolean {
  const at = c.get("reauthAt");
  return !!at && now() - at <= SUDO_WINDOW;
}

/** 敏感動作：5 分鐘內要用 Passkey 重新驗證過 */
export function requireSudo(c: Context<AppEnv>) {
  if (!hasSudo(c)) throw new HttpError(403, "Re-authentication required", "reauth_required");
}

/** CSRF：非 GET 請求必須來自自己的網站，且是 JSON */
export const csrf: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    if (c.req.header("origin") !== c.env.ORIGIN) throw new HttpError(403, "Origin not allowed", "bad_origin");
    if (!(c.req.header("content-type") || "").startsWith("application/json")) {
      throw new HttpError(415, "Content-Type must be application/json", "bad_content_type");
    }
  }
  await next();
};
