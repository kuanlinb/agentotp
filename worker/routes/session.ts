// Session cookie、CSRF、重新驗證（sudo）
import type { Context, MiddlewareHandler } from "hono";
import type { Env, User } from "../env";
import { batchIf, type Cond } from "../lib/db";
import { HttpError, b64url, clientIp, now, randomBytes, sha256hex, userAgent } from "../lib/util";

export const COOKIE = "__Host-abx_s";
export const IDLE = 7 * 86400;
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

/**
 * 新的工作階段：寫入用的敘述，和寫好之後設 cookie 的函式。credId 是這次登入用的 Passkey，移除它時會一併登出這個工作階段。
 * 寫入的那一刻 Passkey 要還在、使用者沒被停用：驗證身分的途中可能剛好被移除
 */
export async function newSession(c: Context<AppEnv>, userId: string, credId: string) {
  const token = b64url(randomBytes(32));
  const t = now();
  const insert = c.env.DB.prepare(
    `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, reauth_at, ip, ua, cred_id)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.cred_id = ? AND p.user_id = ? AND u.disabled_at IS NULL)`,
  ).bind(await sha256hex(token), userId, t, t, t + ABSOLUTE, t, clientIp(c.req.raw), userAgent(c.req.raw), credId, credId, userId);
  return { insert, setCookie: () => c.header("set-cookie", `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${ABSOLUTE}`) };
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

/**
 * 會給出權限、放寬保護或踢掉別台裝置的寫入：寫入的那一刻這個裝置還登入著、cond 也成立才寫。
 * 請求途中被登出或停用就丟 401，管理員身分被拿掉就丟 403；cond 不成立回傳 null。沒有 cond 時，沒寫成一定會丟錯
 */
export async function writeSignedIn(c: Context<AppEnv>, stmts: D1PreparedStatement[]): Promise<D1Result[]>;
export async function writeSignedIn(c: Context<AppEnv>, stmts: D1PreparedStatement[], when: Cond): Promise<D1Result[] | null>;
export async function writeSignedIn(c: Context<AppEnv>, stmts: D1PreparedStatement[], when?: Cond) {
  const { role } = c.get("user");
  const [cond, ...binds] = when ?? ["1"];
  const res = await batchIf(c.env, [
    `EXISTS (SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id_hash = ? AND s.revoked_at IS NULL AND u.disabled_at IS NULL AND u.role IN (?, 'admin')) AND (${cond})`,
    c.get("sessionHash"), role, ...binds,
  ], stmts);
  if (!res) {
    if (!(await loadSession(c))) throw new HttpError(401, "Sign in required", "unauthenticated");
    // 沒有 cond 也要丟：管理員身分可能在寫入那一刻被拿掉，現在又拿回來了
    if (!when || (role === "admin" && c.get("user").role !== role)) throw new HttpError(403, "Admins only", "forbidden");
  }
  return res;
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

/**
 * 作廢這個使用者的裝置能再進來的連結（batch 用的敘述）：加裝置連結、已經打開正在建立 Passkey 的那一步，
 * 還有他當管理員時建立的邀請和復原連結（可以是新的管理員，也可以是他自己的復原）。
 * 移除 Passkey、登出其他裝置、復原、停用使用者時都要做，不然被踢掉的裝置還能用手上的連結回來。
 * 別人給他的復原連結不動：掉了的裝置也能按「登出其他裝置」，不能讓它擋住本人復原
 */
export const dropOwnLinks = (env: Env, userId: string, andWhere = "1", ...binds: unknown[]) => [
  env.DB.prepare(`DELETE FROM challenges WHERE user_id = ? AND purpose IN ('device-link', 'devreg', 'addkey') AND ${andWhere}`).bind(userId, ...binds),
  dropInvites(env, `created_by = ? AND ${andWhere}`, userId, ...binds),
];

/**
 * 作廢還沒用的邀請和復原連結。期限改成 0，不是「剛剛過期」：同時進行的另一個請求可能早幾秒開始、卻晚一點才寫，
 * 用它手上的時間來看，剛過期的連結還有效
 */
export function dropInvites(env: Env, where: string, ...binds: unknown[]) {
  return env.DB.prepare(`UPDATE invites SET expires_at = 0 WHERE used_at IS NULL AND ${where} RETURNING target_user_id`).bind(...binds);
}

/** 給這個使用者的復原連結：用掉其中一個、或使用者被停用時，其他的不能再用 */
export const dropRecoveryLinks = (env: Env, userId: string) => dropInvites(env, "target_user_id = ? AND kind = 'recovery'", userId);
