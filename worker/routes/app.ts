// 給網頁 App 用的 API（需要登入）
import { Hono } from "hono";
import type { Context } from "hono";
import type { AccountRow, Env } from "../env";
import type { AppEnv } from "./session";
import { hasSudo, requireAdmin, requireSudo, requireUser } from "./session";
import { HttpError, b64url, now, randomBytes, randomId, reqMeta, sha256hex, userAgent } from "../lib/util";
import { SHARED_ACCESS_EVENTS, audit, computeCode, connectionAccounts, dailyCounter, visibleAccounts } from "../lib/core";
import type { Connection } from "../env";
import { currentKeyVersion, encryptSecret, decryptSecret } from "../lib/crypto";
import { toOtpauth } from "../../shared/backup";
import { rekeyVapid, vapidKeyVersion } from "../lib/vapid";
import { keyring } from "../lib/keys";
import { newApiToken } from "../lib/tokens";
import { APP_NAME } from "../../shared/brand";
import { csvCell } from "../lib/csv";
import { consentCookie, consentTtl, openConsent } from "../lib/consent";
import { getVapid } from "../lib/vapid";
import { notifyUser } from "../lib/push";
import { OtpError, parseAnyUri, validateParams, type OtpParams } from "../../shared/otp";
import { authorizationErrorRedirect } from "@cloudflare/workers-oauth-provider";

export const app = new Hono<AppEnv>();
app.use("*", requireUser);

const reqInfo = (c: Context<AppEnv>) => reqMeta(c.req.raw);

async function ownAccount(c: Context<AppEnv>, id: string): Promise<AccountRow> {
  const a = await c.env.DB.prepare(`SELECT * FROM accounts WHERE id = ? AND owner_id = ?`).bind(id, c.get("user").id).first<AccountRow>();
  if (!a) throw new HttpError(404, "Account not found, or you are not the owner", "account_not_found");
  return a;
}

// ---------- 保險箱 ----------

app.get("/vault", async (c) => {
  const user = c.get("user");
  const accounts = await visibleAccounts(c.env, user.id);
  const { results: shares } = await c.env.DB.prepare(
    `SELECT s.account_id, s.grantee_id, u.display_name, s.accepted_at IS NULL AS pending FROM shares s JOIN accounts a ON a.id = s.account_id
       JOIN users u ON u.id = s.grantee_id WHERE a.owner_id = ?`,
  ).bind(user.id).all<{ account_id: string; grantee_id: string; display_name: string; pending: number }>();
  // 別人想分享給我、我還沒接受的
  const { results: invitations } = await c.env.DB.prepare(
    `SELECT a.id AS account_id, a.issuer, a.label, u.display_name AS owner_name, s.created_at
       FROM shares s JOIN accounts a ON a.id = s.account_id JOIN users u ON u.id = a.owner_id
      WHERE s.grantee_id = ? AND s.accepted_at IS NULL AND u.disabled_at IS NULL ORDER BY s.created_at DESC LIMIT 100`,
  ).bind(user.id).all();
  const items = await Promise.all(accounts.map(async (a) => ({
    id: a.id, digits: a.digits, algorithm: a.algorithm,
    require_approval: !!a.require_approval, notify_access: !!a.notify_access, owner_id: a.owner_id, owner_name: a.owner_name, mine: a.owner_id === user.id,
    shared_with: shares.filter((s) => s.account_id === a.id).map((s) => ({ id: s.grantee_id, name: s.display_name, pending: !!s.pending })),
    // 一筆算不出來（金鑰版本不見、資料損壞）只標記那一筆，不讓整頁失敗
    ...(await computeCode(c.env, a).catch((e: Error) => {
      console.error("vault code failed", a.id, e.message);
      const dash = "-".repeat(a.digits);
      return { account_id: a.id, issuer: a.issuer, label: a.label, period: a.period, code: dash, next_code: dash, expires_in: a.period, error: "unreadable" };
    })),
  })));
  // 在 App 裡看碼要留紀錄（每人每個帳號每小時最多一筆），寫完才回應
  if (accounts.length) {
    const m = reqInfo(c);
    const t = now();
    // 紀錄寫不進去（例如額度用完）時仍然給碼，避免整個服務停擺；錯誤留在 log
    await c.env.DB.prepare(
      `INSERT INTO audit_log (ts, actor_user_id, owner_user_id, actor_type, account_id, event, outcome, ip, ua, country, city, network)
       SELECT ?1, ?2, a.owner_id, 'user', a.id, 'code.view', 'ok', ?3, ?4, ?5, ?6, ?7
         FROM accounts a
        WHERE a.id IN (SELECT value FROM json_each(?8))
          AND NOT EXISTS (SELECT 1 FROM audit_log l WHERE l.actor_user_id = ?2 AND l.account_id = a.id AND l.event = 'code.view' AND l.ts > ?1 - 3600)`,
    ).bind(t, user.id, m.ip, m.ua, m.country, m.city, m.network, JSON.stringify(accounts.map((a) => a.id))).run()
      .catch((e: Error) => console.error("code.view audit failed", e.message));
  }
  return c.json({ server_time: Date.now(), accounts: items, share_invitations: invitations });
});

/** 只列帳號、不算驗證碼（選帳號用，省 CPU） */
// 介面語言：推播通知用這個語言
app.patch("/me", async (c) => {
  const { locale } = await c.req.json<{ locale?: string }>();
  if (locale !== "en" && locale !== "zh-Hant") throw new HttpError(400, "locale must be en or zh-Hant", "invalid_locale");
  await c.env.DB.prepare(`UPDATE users SET locale = ? WHERE id = ?`).bind(locale, c.get("user").id).run();
  return c.json({ ok: true });
});

app.get("/accounts", async (c) => {
  const user = c.get("user");
  const accounts = await visibleAccounts(c.env, user.id);
  return c.json({
    accounts: accounts.map((a) => ({ id: a.id, issuer: a.issuer, label: a.label, owner_name: a.owner_name, mine: a.owner_id === user.id,
      // 「先問我」：同意頁和建立 token 時讓使用者逐帳號設定；分享來的帳號只顯示會問誰
      require_approval: !!a.require_approval })),
  });
});

const MAX_IMPORT = 40;

/** 一次寫入（D1 batch 是原子的：要嘛全部成功、要嘛全部失敗） */
async function insertAccounts(env: Env, ownerId: string, list: OtpParams[]) {
  const t = now();
  const rows = await Promise.all(list.map(async (p) => {
    const id = randomId();
    return { id, p, sec: await encryptSecret(env, id, ownerId, p.secret) };
  }));
  if (!rows.length) return [];
  await env.DB.batch(rows.map(({ id, p, sec }) => env.DB.prepare(
    `INSERT INTO accounts (id, owner_id, issuer, label, secret_ct, iv, key_version, algorithm, digits, period, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, ownerId, p.issuer || p.label, p.label, sec.secret_ct, sec.iv, sec.key_version, p.algorithm, p.digits, p.period, t, t)));
  return rows.map(({ id, p }) => ({ id, issuer: p.issuer || p.label, label: p.label }));
}

/** 開關只收 true/false：送 0、null 或 "" 不能被當成「沒有要關掉」而跳過重新驗證 */
function optionalBool(v: unknown, name: string): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new HttpError(400, `${name} must be true or false`, "bad_request");
  return v;
}

const otpFailure = (e: unknown) => ({ code: e instanceof OtpError ? e.code : "invalid_uri", message: (e as Error).message });

app.post("/accounts", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ uris?: string[]; manual?: Partial<OtpParams> }>();
  const failed: { code: string; message: string }[] = [];
  const skipped: string[] = [];
  const inputs = (body.uris || []).slice(0, 50);
  const params: OtpParams[] = [];
  for (const raw of inputs) {
    try {
      const r = parseAnyUri(String(raw));
      params.push(...r.accounts);
      skipped.push(...r.skipped);
    } catch (e) {
      failed.push(otpFailure(e));
    }
  }
  if (body.manual) {
    try {
      const m = body.manual;
      params.push(validateParams({
        issuer: String(m.issuer || ""), label: String(m.label || ""), secret: String(m.secret || ""),
        algorithm: (m.algorithm || "SHA1") as OtpParams["algorithm"], digits: Number(m.digits || 6), period: Number(m.period || 30),
      }));
    } catch (e) {
      failed.push(otpFailure(e));
    }
  }
  const owned = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM accounts WHERE owner_id = ?`).bind(user.id).first<{ n: number }>();
  if ((owned?.n ?? 0) + params.length > 300) throw new HttpError(400, "Each user can have at most 300 accounts", "account_limit");
  if (params.length > MAX_IMPORT) {
    throw new HttpError(400, `At most ${MAX_IMPORT} accounts per import (got ${params.length})`, "import_too_many", { max: MAX_IMPORT, count: params.length });
  }
  const created = await insertAccounts(c.env, user.id, params);
  if (created.length) {
    await audit(c.env, {
      actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "account.add", outcome: "ok", ...reqInfo(c),
      detail: { count: created.length, ids: created.map((a) => a.id) },
    });
  }
  // 全部失敗：用第一個錯誤回應，網頁會依 code 翻譯
  if (!created.length && failed.length) throw new HttpError(400, failed[0].message, failed[0].code);
  return c.json({ created, failed, skipped }, created.length ? 201 : 400);
});

/** 某個帳號最近的存取紀錄（擁有者和被分享者都看得到完整紀錄） */
app.get("/accounts/:id/activity", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const a = (await visibleAccounts(c.env, user.id)).find((x) => x.id === id);
  if (!a) throw new HttpError(404, "Account not found", "account_not_found");
  // 擁有者看全部；被分享者只看從分享開始之後的紀錄
  let since = 0;
  if (a.owner_id !== user.id) {
    const s = await c.env.DB.prepare(`SELECT accepted_at FROM shares WHERE account_id = ? AND grantee_id = ?`).bind(id, user.id).first<{ accepted_at: number | null }>();
    since = s?.accepted_at ?? Number.MAX_SAFE_INTEGER;
  }
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.ts, l.actor_type, l.event, l.outcome, ${ownNetworkCols("?3")},
            cn.name AS connection_name, cn.kind AS connection_kind, u.display_name AS actor_name
       FROM audit_log l LEFT JOIN connections cn ON cn.id = l.connection_id LEFT JOIN users u ON u.id = l.actor_user_id
      WHERE l.account_id = ?1 AND l.event IN ${SHARED_ACCESS_EVENTS} AND (l.ts >= ?2 OR l.actor_user_id = ?3)
      ORDER BY l.id DESC LIMIT 15`,
  ).bind(id, since, user.id).all();
  return c.json({ entries: results });
});

/** 在 App 裡按了複製 */
app.post("/accounts/:id/copied", async (c) => {
  const user = c.get("user");
  const a = (await visibleAccounts(c.env, user.id)).find((x) => x.id === c.req.param("id"));
  if (!a) throw new HttpError(404, "Account not found", "account_not_found");
  if (await dailyCounter(c.env, `copy:${user.id}`, 300)) {
    await audit(c.env, { actor_user_id: user.id, owner_user_id: a.owner_id, actor_type: "user", account_id: a.id, event: "code.copy", outcome: "ok", ...reqInfo(c) });
  }
  return c.json({ ok: true });
});

app.patch("/accounts/:id", async (c) => {
  const a = await ownAccount(c, c.req.param("id"));
  const body = await c.req.json<{ issuer?: string; label?: string; require_approval?: unknown; notify_access?: unknown }>();
  const reqIn = optionalBool(body.require_approval, "require_approval");
  const notifyIn = optionalBool(body.notify_access, "notify_access");
  // 關掉審核或取碼通知都是放寬保護，要重新驗證
  if ((reqIn === false && a.require_approval) || (notifyIn === false && a.notify_access)) requireSudo(c);
  const issuer = body.issuer !== undefined ? String(body.issuer).trim().slice(0, 100) : a.issuer;
  const label = body.label !== undefined ? String(body.label).trim().slice(0, 200) : a.label;
  // 改名也要重新驗證：審核通知只顯示名稱，偷到登入狀態的人不能把「銀行」改成「測試帳號」騙你按允許
  if (issuer !== a.issuer || label !== a.label) requireSudo(c);
  if (!issuer) throw new HttpError(400, "Service name is required", "empty_issuer");
  const req = reqIn !== undefined ? (reqIn ? 1 : 0) : a.require_approval;
  const notify = notifyIn !== undefined ? (notifyIn ? 1 : 0) : a.notify_access;
  await c.env.DB.prepare(`UPDATE accounts SET issuer = ?, label = ?, require_approval = ?, notify_access = ?, updated_at = ? WHERE id = ?`)
    .bind(issuer, label, req, notify, now(), a.id).run();
  await audit(c.env, {
    actor_user_id: a.owner_id, owner_user_id: a.owner_id, actor_type: "user", account_id: a.id, event: "account.update", outcome: "ok",
    ...reqInfo(c), detail: { require_approval: !!req, notify_access: !!notify },
  });
  return c.json({ ok: true });
});

app.delete("/accounts/:id", async (c) => {
  requireSudo(c);
  const a = await ownAccount(c, c.req.param("id"));
  await c.env.DB.prepare(`DELETE FROM accounts WHERE id = ?`).bind(a.id).run();
  await audit(c.env, { actor_user_id: a.owner_id, owner_user_id: a.owner_id, actor_type: "user", account_id: a.id, event: "account.delete", outcome: "ok", ...reqInfo(c), detail: { issuer: a.issuer } });
  return c.json({ ok: true });
});

app.post("/accounts/:id/export", async (c) => {
  requireSudo(c);
  const user = c.get("user");
  const a = await ownAccount(c, c.req.param("id"));
  if (!(await dailyCounter(c.env, `export:${user.id}`, 10))) throw new HttpError(429, "Daily export limit reached", "export_limit");
  const secret = await decryptSecret(c.env, a);
  const uri = toOtpauth({ issuer: a.issuer, label: a.label, secret, algorithm: a.algorithm, digits: a.digits, period: a.period });
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", account_id: a.id, event: "account.export", outcome: "ok", ...reqInfo(c) });
  c.executionCtx.waitUntil(notifyUser(c.env, user.id, (tx) => ({ ...tx.secretExported(a.issuer), url: "/activity" })));
  return c.json({ uri });
});

// 備份：一次匯出自己擁有的所有帳號（分享給我的不含）。瀏覽器拿到後自己加密成備份檔
app.post("/export", async (c) => {
  requireSudo(c);
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(`SELECT * FROM accounts WHERE owner_id = ? ORDER BY issuer, label`).bind(user.id).all<AccountRow>();
  const accounts: OtpParams[] = [];
  const failed: { issuer: string; label: string }[] = [];
  // 金鑰出問題時最需要備份：解不開的那幾筆跳過並回報，其他照常匯出
  for (const a of results) {
    try {
      accounts.push({ issuer: a.issuer, label: a.label, secret: await decryptSecret(c.env, a), algorithm: a.algorithm, digits: a.digits, period: a.period });
    } catch (e) {
      console.error("export failed", a.id, (e as Error).message);
      failed.push({ issuer: a.issuer, label: a.label });
    }
  }
  if (!(await dailyCounter(c.env, `export:${user.id}`, 10))) throw new HttpError(429, "Daily export limit reached", "export_limit");
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "account.export_all", outcome: "ok", ...reqInfo(c), detail: { count: accounts.length } });
  c.executionCtx.waitUntil(notifyUser(c.env, user.id, (tx) => ({ ...tx.allExported(accounts.length), url: "/activity" })));
  return c.json({ accounts, failed });
});

// ---------- 分享 ----------

app.get("/users", async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT id, display_name FROM users WHERE disabled_at IS NULL AND id != ? ORDER BY display_name`)
    .bind(c.get("user").id).all();
  return c.json({ users: results });
});

app.post("/accounts/:id/shares", async (c) => {
  requireSudo(c);
  const a = await ownAccount(c, c.req.param("id"));
  const { user_id } = await c.req.json<{ user_id: string }>();
  const target = await c.env.DB.prepare(`SELECT id, display_name FROM users WHERE id = ? AND disabled_at IS NULL`).bind(String(user_id)).first<{ id: string; display_name: string }>();
  if (!target || target.id === a.owner_id) throw new HttpError(400, "User not found", "invalid_user");
  // 已接受的最多 100 個；還沒接受的邀請另外最多 20 個，別人塞滿邀請也不會讓你收不到真正的分享
  const received = await c.env.DB.prepare(
    `SELECT SUM(accepted_at IS NOT NULL) AS accepted, SUM(accepted_at IS NULL) AS pending FROM shares WHERE grantee_id = ?`,
  ).bind(target.id).first<{ accepted: number | null; pending: number | null }>();
  if ((received?.accepted ?? 0) >= 100) throw new HttpError(400, "This user has reached the share limit (100)", "share_limit");
  if ((received?.pending ?? 0) >= 20) throw new HttpError(400, "This user has too many pending share invitations (20)", "share_pending_limit");
  // 對方接受前不生效（accepted_at 是 NULL）：不會出現在對方的保險箱，也不會留下對方開 App 的紀錄
  const r = await c.env.DB.prepare(`INSERT OR IGNORE INTO shares (account_id, grantee_id, created_at) VALUES (?, ?, ?)`).bind(a.id, target.id, now()).run();
  if (r.meta.changes) {
    // 每人每天最多送出 30 個分享邀請（分享、取消、再分享不能拿來一直推播給對方）
    if (!(await dailyCounter(c.env, `share:${a.owner_id}`, 30))) {
      await c.env.DB.prepare(`DELETE FROM shares WHERE account_id = ? AND grantee_id = ? AND accepted_at IS NULL`).bind(a.id, target.id).run();
      throw new HttpError(429, "Daily share limit reached (30)", "share_daily_limit");
    }
    await audit(c.env, { actor_user_id: a.owner_id, owner_user_id: a.owner_id, actor_type: "user", account_id: a.id, event: "account.share", outcome: "ok", ...reqInfo(c), detail: { to: target.display_name } });
    c.executionCtx.waitUntil(notifyUser(c.env, target.id, (tx) => ({ ...tx.shared(c.get("user").display_name, a.issuer), url: "/" })));
  }
  return c.json({ ok: true, pending: true });
});

/** 被分享的人接受分享；拒絕就用 DELETE /accounts/:id/shares/:自己的 id */
app.post("/accounts/:id/shares/accept", async (c) => {
  // 接受後就看得到這個帳號的碼：偷到登入狀態的人不能替你接受
  requireSudo(c);
  const user = c.get("user");
  const id = c.req.param("id");
  const r = await c.env.DB.prepare(
    `UPDATE shares SET accepted_at = ? WHERE account_id = ? AND grantee_id = ? AND accepted_at IS NULL
       AND EXISTS (SELECT 1 FROM accounts a JOIN users u ON u.id = a.owner_id WHERE a.id = shares.account_id AND u.disabled_at IS NULL)
     RETURNING (SELECT owner_id FROM accounts WHERE id = shares.account_id) AS owner_id`,
  ).bind(now(), id, user.id).first<{ owner_id: string }>();
  if (!r) throw new HttpError(404, "Share invitation not found", "share_not_found");
  await audit(c.env, { actor_user_id: user.id, owner_user_id: r.owner_id, actor_type: "user", account_id: id, event: "share.accept", outcome: "ok", ...reqInfo(c) });
  return c.json({ ok: true });
});

app.delete("/accounts/:id/shares/:uid", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id"), uid = c.req.param("uid");
  const a = await c.env.DB.prepare(`SELECT * FROM accounts WHERE id = ?`).bind(id).first<AccountRow>();
  // 擁有者可以取消分享；被分享的人可以自己退出
  if (!a || (a.owner_id !== user.id && uid !== user.id)) throw new HttpError(404, "Share not found", "share_not_found");
  // 沒有這筆分享就不做事、不寫紀錄（否則知道帳號 id 的人可以一直往擁有者的紀錄塞東西）
  const existing = await c.env.DB.prepare(`SELECT 1 FROM shares WHERE account_id = ? AND grantee_id = ?`).bind(id, uid).first();
  if (!existing) throw new HttpError(404, "Share not found", "share_not_found");
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM shares WHERE account_id = ? AND grantee_id = ?`).bind(id, uid),
    // 對方的連線也一併失去這個帳號
    c.env.DB.prepare(`DELETE FROM connection_accounts WHERE account_id = ? AND connection_id IN (SELECT id FROM connections WHERE user_id = ?)`).bind(id, uid),
    // 「一段時間內不用再問」的授權也撤銷：之後重新分享時，對方的 AI 要重新經過審核
    c.env.DB.prepare(`UPDATE approval_grants SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL AND connection_id IN (SELECT id FROM connections WHERE user_id = ?)`).bind(now(), id, uid),
    // 還沒用掉的核准也作廢
    c.env.DB.prepare(`UPDATE approvals SET status = 'expired' WHERE account_id = ? AND status IN ('pending', 'approved') AND connection_id IN (SELECT id FROM connections WHERE user_id = ?)`).bind(id, uid),
  ]);
  await audit(c.env, { actor_user_id: user.id, owner_user_id: a.owner_id, actor_type: "user", account_id: id, event: "account.unshare", outcome: "ok", ...reqInfo(c) });
  return c.json({ ok: true });
});

// ---------- 連線（給 agent）----------

app.get("/connections", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT id, kind, name, scope_all, always_ask, created_at, last_used_at, last_ip, expires_at, revoked_at, oauth_client_id
       FROM connections WHERE user_id = ? ORDER BY revoked_at IS NOT NULL, created_at DESC LIMIT 100`,
  ).bind(user.id).all<{ id: string }>();
  const { results: links } = await c.env.DB.prepare(
    `SELECT ca.connection_id, ca.account_id FROM connection_accounts ca JOIN connections cn ON cn.id = ca.connection_id WHERE cn.user_id = ?`,
  ).bind(user.id).all<{ connection_id: string; account_id: string }>();
  return c.json({
    connections: results.map((r) => ({ ...r, account_ids: links.filter((l) => l.connection_id === r.id).map((l) => l.account_id) })),
  });
});

/** 有效連線（未撤銷、未過期）是否已達上限；excludeClientId：重新連接時會被取代的那個 App 不算 */
async function tooManyConnections(env: Env, userId: string, excludeClientId?: string) {
  const active = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM connections WHERE user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
       AND (? IS NULL OR oauth_client_id IS NULL OR oauth_client_id != ?)`,
  ).bind(userId, now(), excludeClientId ?? null, excludeClientId ?? null).first<{ n: number }>();
  return (active?.n ?? 0) >= 20;
}

async function revokeOauthGrants(env: Env, userId: string, connectionIds: string[]) {
  if (!connectionIds.length) return;
  try {
    let cursor: string | undefined;
    do {
      const page = await env.OAUTH_PROVIDER.listUserGrants(userId, { cursor });
      for (const g of page.items) if (connectionIds.includes(g.metadata?.connectionId)) await env.OAUTH_PROVIDER.revokeGrant(g.id, userId);
      cursor = page.cursor;
    } while (cursor);
  } catch (e) {
    console.error("revokeGrant failed", (e as Error).message);
  }
}

async function assertScope(env: Env, userId: string, all: boolean, ids: string[]) {
  const visible = await visibleAccounts(env, userId);
  const visibleIds = new Set(visible.map((a) => a.id));
  // 「全部」= 自己擁有的帳號；別人分享的帳號要明確勾選，勾了就保留
  const own = new Set(visible.filter((a) => a.owner_id === userId).map((a) => a.id));
  const chosen = [...new Set(ids)].filter((id) => visibleIds.has(id) && !(all && own.has(id)));
  if (!all && !chosen.length) throw new HttpError(400, "Pick at least one account, or all", "invalid_scope");
  return chosen;
}

/** 調整後的範圍若包含目前連不到的帳號，就算擴大，需要重新驗證 */
async function widensScope(env: Env, userId: string, conn: Connection, all: boolean, ids: string[]) {
  const current = new Set((await connectionAccounts(env, conn)).map((a) => a.id));
  const visible = await visibleAccounts(env, userId);
  const next = visible.filter((a) => (all && a.owner_id === userId) || ids.includes(a.id)).map((a) => a.id);
  return next.some((id) => !current.has(id));
}

async function setConnectionAccounts(env: Env, userId: string, connectionId: string, all: boolean, ids: string[]) {
  const chosen = await assertScope(env, userId, all, ids);
  await env.DB.batch([
    env.DB.prepare(`UPDATE connections SET scope_all = ? WHERE id = ?`).bind(all ? 1 : 0, connectionId),
    env.DB.prepare(`DELETE FROM connection_accounts WHERE connection_id = ?`).bind(connectionId),
    ...chosen.map((id) => env.DB.prepare(`INSERT INTO connection_accounts (connection_id, account_id) VALUES (?, ?)`).bind(connectionId, id)),
  ]);
}

app.post("/connections", async (c) => {
  requireSudo(c);
  const user = c.get("user");
  const body = await c.req.json<{ name: string; all?: boolean; account_ids?: string[]; expires_days?: number }>();
  const name = String(body.name || "").trim().slice(0, 40);
  if (!name) throw new HttpError(400, "Name is required", "invalid_name");
  const days = Number(body.expires_days || 0);
  if (await tooManyConnections(c.env, user.id)) throw new HttpError(400, "Too many connections (limit 20)", "connection_limit");
  await assertScope(c.env, user.id, !!body.all, body.account_ids || []);
  const tok = await newApiToken();
  await c.env.DB.prepare(
    `INSERT INTO connections (id, user_id, kind, name, token_hash, scope_all, created_at, expires_at) VALUES (?, ?, 'token', ?, ?, 0, ?, ?)`,
  ).bind(tok.id, user.id, name, tok.hash, now(), days > 0 ? now() + Math.min(days, 3650) * 86400 : null).run();
  await setConnectionAccounts(c.env, user.id, tok.id, !!body.all, body.account_ids || []);
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", connection_id: tok.id, event: "connection.create", outcome: "ok", ...reqInfo(c), detail: { name } });
  return c.json({ id: tok.id, token: tok.token }, 201);
});

app.patch("/connections/:id", async (c) => {
  const user = c.get("user");
  const conn = await c.env.DB.prepare(`SELECT * FROM connections WHERE id = ? AND user_id = ? AND revoked_at IS NULL`)
    .bind(c.req.param("id"), user.id).first<Connection>();
  if (!conn) throw new HttpError(404, "Connection not found", "connection_not_found");
  const body = await c.req.json<{ all?: unknown; account_ids?: string[]; name?: string; always_ask?: unknown }>();
  const alwaysAsk = optionalBool(body.always_ask, "always_ask");
  const all = optionalBool(body.all, "all");
  // 改成「全部帳號」連之後新增的帳號也會開放，就算目前已經勾滿也算擴大
  if (all === true && !conn.scope_all) requireSudo(c);
  // 關掉「一律要審核」等於放寬權限，要重新驗證
  if (alwaysAsk === false && conn.always_ask) requireSudo(c);
  // 擴大範圍（多了任何目前連不到的帳號）需要重新驗證；縮小不用
  if ((all !== undefined || body.account_ids) && (await widensScope(c.env, user.id, conn, !!all, body.account_ids || []))) requireSudo(c);
  if (body.name && String(body.name).slice(0, 40) !== conn.name) requireSudo(c);
  if (body.name) await c.env.DB.prepare(`UPDATE connections SET name = ? WHERE id = ?`).bind(String(body.name).slice(0, 40), conn.id).run();
  if (alwaysAsk !== undefined) await c.env.DB.prepare(`UPDATE connections SET always_ask = ? WHERE id = ?`).bind(alwaysAsk ? 1 : 0, conn.id).run();
  if (all !== undefined || body.account_ids) await setConnectionAccounts(c.env, user.id, conn.id, !!all, body.account_ids || []);
  await audit(c.env, {
    actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", connection_id: conn.id, event: "connection.update", outcome: "ok", ...reqInfo(c),
    ...(alwaysAsk !== undefined && { detail: { always_ask: alwaysAsk } }),
  });
  return c.json({ ok: true });
});

/** 撤銷連線：D1 立刻擋住；OAuth 那邊盡量也撤銷。actor 是按下撤銷的人（可能是被分享帳號的擁有者） */
async function revokeConnection(c: Context<AppEnv>, conn: { id: string; kind: string; user_id: string }) {
  const user = c.get("user");
  await c.env.DB.prepare(`UPDATE connections SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).bind(now(), conn.id).run();
  if (conn.kind === "oauth") await revokeOauthGrants(c.env, conn.user_id, [conn.id]);
  await audit(c.env, { actor_user_id: user.id, owner_user_id: conn.user_id, actor_type: "user", connection_id: conn.id, event: "connection.revoke", outcome: "ok", ...reqInfo(c) });
}

app.delete("/connections/:id", async (c) => {
  const conn = await c.env.DB.prepare(`SELECT id, kind, user_id FROM connections WHERE id = ? AND user_id = ?`).bind(c.req.param("id"), c.get("user").id)
    .first<{ id: string; kind: string; user_id: string }>();
  if (!conn) throw new HttpError(404, "Connection not found", "connection_not_found");
  await revokeConnection(c, conn);
  return c.json({ ok: true });
});

// ---------- 使用紀錄 ----------

/** 「要求允許」紀錄寫下時都是 pending；顯示時改看那個要求現在的狀態（過了期限還沒處理的算 expired；30 天後要求被清掉就是 NULL） */
const REQUEST_STATE = `(SELECT CASE WHEN ap.status IN ('pending', 'approved') AND ap.expires_at <= CAST(strftime('%s', 'now') AS INTEGER)
  THEN 'expired' ELSE ap.status END FROM approvals ap WHERE ap.id = json_extract(l.detail, '$.approval_id'))`;

const AUDIT_KINDS: Record<string, string> = {
  codes: `l.event IN ('code.issue', 'code.view', 'code.copy')`,
  ai: `l.actor_type = 'connection'`,
  people: `l.actor_type = 'user'`,
  problems: `l.outcome IN ('denied', 'error') OR (l.event = 'approval.request' AND ${REQUEST_STATE} IN ('pending', 'expired')) OR l.event IN ('approval.deny', 'account.export', 'connection.revoke', 'passkey.recovery')`,
};

/** 別的使用者（分享的另一方、管理員）做的事，只顯示誰、做了什麼，不顯示對方的 IP、地點和瀏覽器 */
const ownNetworkCols = (viewer: string) => ["ip", "ua", "country", "city", "network"]
  .map((k) => `CASE WHEN l.actor_user_id IS NULL OR l.actor_user_id = ${viewer} THEN l.${k} END AS ${k}`).join(", ");

async function queryAudit(c: Context<AppEnv>, limit: number) {
  const user = c.get("user");
  const q = c.req.query();
  const filters = ["l.id < ?2"];
  const binds: unknown[] = [user.id, Number(q.before || 0) || Number.MAX_SAFE_INTEGER];
  const add = (sql: string, v: unknown) => { binds.push(v); filters.push(sql.replace("?", `?${binds.length}`)); };
  if (q.account) add("l.account_id = ?", q.account);
  if (q.connection) add("l.connection_id = ?", q.connection);
  if (q.actor) add("l.actor_user_id = ?", q.actor);
  if (q.since && Number.isFinite(Number(q.since))) add("l.ts >= ?", Number(q.since));
  if (q.kind && Object.prototype.hasOwnProperty.call(AUDIT_KINDS, q.kind)) filters.push(`(${AUDIT_KINDS[q.kind]})`);
  const f = filters.join(" AND ");
  // 看得到的紀錄 = 自己做的 ∪ 別人對自己帳號做的 ∪ 被分享帳號上（分享之後）的取用事件。三段各自走索引，避免掃整張表
  const visibleIds = `
    SELECT id FROM (SELECT l.id FROM audit_log l WHERE l.actor_user_id = ?1 AND ${f} ORDER BY l.id DESC LIMIT ${limit})
    UNION
    SELECT id FROM (SELECT l.id FROM audit_log l WHERE l.owner_user_id = ?1 AND ${f} ORDER BY l.id DESC LIMIT ${limit})
    UNION
    SELECT id FROM (SELECT l.id FROM shares s JOIN audit_log l ON l.account_id = s.account_id AND s.accepted_at IS NOT NULL AND l.ts >= s.accepted_at
                     WHERE s.grantee_id = ?1 AND l.event IN ${SHARED_ACCESS_EVENTS} AND ${f} ORDER BY l.id DESC LIMIT ${limit})`;
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.ts, l.actor_type, l.event, l.outcome, CASE WHEN l.event = 'approval.request' THEN ${REQUEST_STATE} END AS request_state,
            ${ownNetworkCols("?1")}, l.detail, l.account_id, l.connection_id,
            l.actor_user_id, a.issuer AS account_issuer, a.label AS account_label, cn.name AS connection_name, cn.kind AS connection_kind,
            u.display_name AS actor_name
       FROM audit_log l
       LEFT JOIN accounts a ON a.id = l.account_id
       LEFT JOIN connections cn ON cn.id = l.connection_id
       LEFT JOIN users u ON u.id = l.actor_user_id
      WHERE l.id IN (${visibleIds})
      ORDER BY l.id DESC LIMIT ${limit}`,
  ).bind(...binds).all<Record<string, unknown>>();
  return results;
}

app.get("/audit", async (c) => c.json({ entries: await queryAudit(c, 50) }));

/** 匯出成 CSV（最多 2000 筆），出事時留證據用 */
app.get("/audit.csv", async (c) => {
  const rows = await queryAudit(c, 2000);
  const cols = ["ts", "event", "outcome", "actor_type", "actor_name", "connection_name", "connection_kind", "account_issuer", "account_label",
    "ip", "country", "city", "network", "ua", "detail"];
  const esc = csvCell;
  const lines = [["time_utc", ...cols.slice(1)].join(",")];
  for (const r of rows) {
    lines.push(cols.map((k) => (k === "ts" ? new Date(Number(r.ts) * 1000).toISOString() : esc(r[k]))).join(","));
  }
  await audit(c.env, { actor_user_id: c.get("user").id, actor_type: "user", event: "audit.export", outcome: "ok", ...reqInfo(c), detail: { rows: rows.length } });
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response("\uFEFF" + lines.join("\r\n"), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="agentotp-activity-${stamp}.csv"`, "cache-control": "no-store" },
  });
});

// ---------- 審核 ----------

app.get("/approvals", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT ap.id, ap.status, ap.created_at, ap.expires_at, CASE WHEN cn.user_id = ap.owner_id THEN ap.ip END AS ip, ap.reason, a.issuer, a.label, cn.name AS connection_name, u.display_name AS requester
       FROM approvals ap JOIN accounts a ON a.id = ap.account_id JOIN connections cn ON cn.id = ap.connection_id
       JOIN users u ON u.id = cn.user_id
      WHERE ap.owner_id = ? AND ap.status = 'pending' AND ap.expires_at > ? ORDER BY ap.created_at DESC`,
  ).bind(c.get("user").id, now()).all();
  return c.json({ approvals: results });
});

app.get("/approvals/:id", async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT ap.id, ap.status, ap.created_at, ap.expires_at, CASE WHEN cn.user_id = ap.owner_id THEN ap.ip END AS ip,
            CASE WHEN cn.user_id = ap.owner_id THEN ap.ua END AS ua, ap.reason, a.issuer, a.label, cn.name AS connection_name, cn.kind,
            cn.user_id = ap.owner_id AS own_connection, u.display_name AS requester
       FROM approvals ap JOIN accounts a ON a.id = ap.account_id JOIN connections cn ON cn.id = ap.connection_id
       JOIN users u ON u.id = cn.user_id WHERE ap.id = ? AND ap.owner_id = ?`,
  ).bind(c.req.param("id"), c.get("user").id).first();
  if (!row) throw new HttpError(404, "Approval not found", "approval_not_found");
  return c.json({ approval: row });
});

/** 核准時可選的「這段時間內不用再問」（秒）；0 = 只放行這一次 */
// GRANT_FOREVER：「以後都不用再問」，直到擁有者取消
export const GRANT_FOREVER = 3650 * 86400;
export const GRANT_SECONDS = [0, 900, 3600, 28800, GRANT_FOREVER];

app.post("/approvals/:id", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ decision: "approve" | "deny" | "deny_revoke"; grant_seconds?: number }>();
  const decision = body.decision;
  if (!["approve", "deny", "deny_revoke"].includes(decision)) throw new HttpError(400, "decision must be approve, deny or deny_revoke", "invalid_decision");
  const grantSeconds = decision === "approve" ? Number(body.grant_seconds ?? 0) : 0;
  if (!GRANT_SECONDS.includes(grantSeconds)) throw new HttpError(400, `grant_seconds must be one of ${GRANT_SECONDS.join(", ")}`, "invalid_grant");
  if (decision === "approve") requireSudo(c);
  const status = decision === "approve" ? "approved" : "denied";
  const t = now();
  const res = await c.env.DB.prepare(
    `UPDATE approvals SET status = ?, decided_at = ?, expires_at = CASE WHEN ? = 'approved' THEN ? ELSE expires_at END
      WHERE id = ? AND owner_id = ? AND status = 'pending' AND expires_at > ?
      RETURNING account_id, connection_id, (SELECT owner_id FROM accounts WHERE id = approvals.account_id) AS account_owner`,
  ).bind(status, t, status, t + 120, c.req.param("id"), user.id, t).first<{ account_id: string; connection_id: string; account_owner: string | null }>();
  if (!res) throw new HttpError(409, "Approval already handled or expired", "not_pending");
  let grantId: string | null = null;
  if (grantSeconds) {
    grantId = randomId();
    await c.env.DB.prepare(
      `INSERT INTO approval_grants (id, owner_id, connection_id, account_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(grantId, user.id, res.connection_id, res.account_id, t, t + grantSeconds).run();
  }
  await audit(c.env, {
    // 記在帳號擁有者名下：被分享者自己核准時，擁有者也看得到結果
    actor_user_id: user.id, owner_user_id: res.account_owner ?? user.id, actor_type: "user", account_id: res.account_id, connection_id: res.connection_id,
    event: decision === "approve" ? "approval.approve" : "approval.deny", outcome: "ok", ...reqInfo(c),
    ...(grantSeconds ? { detail: { grant_seconds: grantSeconds, grant_id: grantId } } : decision === "deny_revoke" ? { detail: { revoked: true } } : {}),
  });
  if (decision === "deny_revoke") {
    // 擁有者可以撤銷「要他帳號的那個連線」，即使連線是別人的（例如分享帳號給朋友，朋友的 AI 亂要碼）
    const conn = await c.env.DB.prepare(`SELECT id, kind, user_id FROM connections WHERE id = ?`).bind(res.connection_id)
      .first<{ id: string; kind: string; user_id: string }>();
    if (conn) await revokeConnection(c, conn);
  }
  return c.json({ ok: true, status, ...(grantId && { grant_id: grantId }) });
});

// ---------- 限時授權 ----------

app.get("/grants", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT g.id, g.created_at, g.expires_at, a.issuer, a.label, cn.name AS connection_name, u.display_name AS requester
       FROM approval_grants g JOIN accounts a ON a.id = g.account_id JOIN connections cn ON cn.id = g.connection_id
       JOIN users u ON u.id = cn.user_id
      WHERE g.owner_id = ? AND g.revoked_at IS NULL AND g.expires_at > ? AND cn.revoked_at IS NULL ORDER BY g.expires_at`,
  ).bind(c.get("user").id, now()).all();
  return c.json({ grants: results });
});

app.delete("/grants/:id", async (c) => {
  const user = c.get("user");
  const r = await c.env.DB.prepare(`UPDATE approval_grants SET revoked_at = ? WHERE id = ? AND owner_id = ? AND revoked_at IS NULL
      RETURNING account_id, connection_id, (SELECT owner_id FROM accounts WHERE id = approval_grants.account_id) AS account_owner`)
    .bind(now(), c.req.param("id"), user.id).first<{ account_id: string; connection_id: string; account_owner: string | null }>();
  if (!r) throw new HttpError(404, "Grant not found", "grant_not_found");
  await audit(c.env, { actor_user_id: user.id, owner_user_id: r.account_owner ?? user.id, actor_type: "user", account_id: r.account_id, connection_id: r.connection_id, event: "grant.revoke", outcome: "ok", ...reqInfo(c) });
  return c.json({ ok: true });
});

// ---------- 推播 ----------

app.get("/push/key", async (c) => c.json({ key: (await getVapid(c.env))?.publicKey ?? null }));

// 只接受瀏覽器推播服務的網址，避免任何登入的人把 Worker 當成對任意網址送請求的跳板
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
function isPushEndpoint(ep: string): boolean {
  try {
    const u = new URL(ep);
    return u.protocol === "https:" && !u.port && !u.username && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

app.post("/push/subscribe", async (c) => {
  const { subscription } = await c.req.json<{ subscription: { endpoint: string; keys: { p256dh: string; auth: string } } }>();
  const ep = String(subscription?.endpoint || "");
  if (!isPushEndpoint(ep) || !subscription.keys?.p256dh || !subscription.keys?.auth) throw new HttpError(400, "Invalid push subscription", "invalid_push_subscription");
  const user = c.get("user");
  // 同一個瀏覽器換帳號登入時，推播網址會一樣：記錄下來，不要靜默改綁
  const prev = await c.env.DB.prepare(`SELECT user_id FROM push_subs WHERE endpoint = ?`).bind(ep).first<{ user_id: string }>();
  // 已經有 5 台時，新裝置會擠掉最舊的那台：要重新驗證，偷到登入狀態的人才不能把擁有者的裝置換成自己的
  if (!prev || prev.user_id !== user.id) {
    const n = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?`).bind(user.id).first<{ n: number }>();
    if ((n?.n ?? 0) >= 5) requireSudo(c);
  }
  await c.env.DB.prepare(
    `INSERT INTO push_subs (id, user_id, endpoint, p256dh, auth, ua, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`,
  ).bind(randomId(), user.id, ep, subscription.keys.p256dh, subscription.keys.auth, userAgent(c.req.raw), now()).run();
  const isNew = !prev || prev.user_id !== user.id;
  if (isNew && !hasSudo(c)) {
    // 寫入後再數一次：同時送出好幾個新訂閱時，前面的檢查每個都會看到少於 5 台
    const n = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?`).bind(user.id).first<{ n: number }>();
    if ((n?.n ?? 0) > 5) {
      await c.env.DB.prepare(`DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?`).bind(ep, user.id).run();
      requireSudo(c);
    }
  }
  // 網頁每次開啟都會重新訂閱：只有新裝置或從別的使用者改綁過來時才寫紀錄
  if (isNew) {
    await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "push.add", outcome: "ok", ...reqInfo(c),
      ...(prev && { detail: { moved_from_another_user: true } }) });
  }
  // 每人最多 5 台裝置：多的刪掉最舊的。只在重新驗證過時做，沒驗證的請求不能擠掉別台（同時送出也一樣）
  if (hasSudo(c)) {
    await c.env.DB.prepare(
      `DELETE FROM push_subs WHERE user_id = ?1 AND id NOT IN (SELECT id FROM push_subs WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 5)`,
    ).bind(c.get("user").id).run();
  }
  return c.json({ ok: true });
});

app.get("/push/devices", async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT id, ua, created_at, failures FROM push_subs WHERE user_id = ? ORDER BY created_at DESC`)
    .bind(c.get("user").id).all();
  return c.json({ devices: results });
});

app.delete("/push/devices/:id", async (c) => {
  // 從裝置清單刪別台要重新驗證：偷到登入狀態的人不能把擁有者的通知裝置清掉
  requireSudo(c);
  const user = c.get("user");
  const r = await c.env.DB.prepare(`DELETE FROM push_subs WHERE id = ? AND user_id = ?`).bind(c.req.param("id"), user.id).run();
  if (r.meta.changes) await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "push.remove", outcome: "ok", ...reqInfo(c) });
  return c.json({ ok: true });
});

app.post("/push/test", async (c) => {
  if (!(await dailyCounter(c.env, `pushtest:${c.get("user").id}`, 20))) throw new HttpError(429, "Daily test notification limit reached", "push_test_limit");
  const results = await notifyUser(c.env, c.get("user").id, (tx) => ({ ...tx.pushTest(APP_NAME), url: "/settings" }));
  return c.json({ ok: results.some((r) => r.ok), results });
});

app.post("/push/unsubscribe", async (c) => {
  const { endpoint } = await c.req.json<{ endpoint: string }>();
  const user = c.get("user");
  const r = await c.env.DB.prepare(`DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?`).bind(String(endpoint), user.id).run();
  if (r.meta.changes) await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "push.remove", outcome: "ok", ...reqInfo(c) });
  return c.json({ ok: true });
});

// ---------- 設定：Passkey、裝置 ----------

app.get("/passkeys", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT cred_id, name, device_type, backed_up, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at`,
  ).bind(c.get("user").id).all();
  return c.json({ passkeys: results });
});

app.delete("/passkeys/:id", async (c) => {
  requireSudo(c);
  const user = c.get("user");
  const count = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?`).bind(user.id).first<{ n: number }>();
  if ((count?.n ?? 0) <= 1) throw new HttpError(400, "At least one passkey must remain", "last_passkey");
  const credId = c.req.param("id");
  const del = await c.env.DB.prepare(`DELETE FROM passkeys WHERE cred_id = ? AND user_id = ?`).bind(credId, user.id).run();
  let signedOut = 0;
  if (del.meta.changes) {
    // 用這把 Passkey 登入的裝置一併登出（例如遺失的手機）。這版以前的工作階段沒記 Passkey，
    // 分不出是哪一把，所以除了目前這個以外也一起登出。
    const r = await c.env.DB.prepare(
      `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id_hash != ? AND (cred_id = ? OR cred_id IS NULL)`,
    ).bind(now(), user.id, c.get("sessionHash"), credId).run();
    signedOut = r.meta.changes ?? 0;
  }
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "passkey.remove", outcome: "ok", ...reqInfo(c), detail: { sessions_revoked: signedOut } });
  return c.json({ ok: true });
});

app.patch("/passkeys/:id", async (c) => {
  // 改名要重新驗證：不能把兩把 Passkey 的名字對調，誘導你刪錯
  requireSudo(c);
  const user = c.get("user");
  const { name } = await c.req.json<{ name: string }>();
  const clean = String(name || "").trim().slice(0, 40);
  if (!clean) throw new HttpError(400, "Name is required", "invalid_name");
  const r = await c.env.DB.prepare(`UPDATE passkeys SET name = ? WHERE cred_id = ? AND user_id = ?`).bind(clean, c.req.param("id"), user.id).run();
  if (r.meta.changes !== 1) throw new HttpError(404, "Passkey not found", "passkey_not_found");
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "passkey.rename", outcome: "ok", ...reqInfo(c), detail: { name: clean } });
  return c.json({ ok: true });
});

app.get("/sessions", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT substr(id_hash, 1, 12) AS id, created_at, last_seen_at, ip, ua, id_hash = ? AS current FROM sessions
      WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC`,
  ).bind(c.get("sessionHash"), c.get("user").id, now()).all();
  return c.json({ sessions: results });
});

app.post("/sessions/revoke-others", async (c) => {
  // 偷到登入狀態的人不能把真正的擁有者踢出去、自己留著
  requireSudo(c);
  const user = c.get("user");
  const r = await c.env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id_hash != ? AND revoked_at IS NULL`)
    .bind(now(), user.id, c.get("sessionHash")).run();
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "session.revoke_others", outcome: "ok", ...reqInfo(c), detail: { count: r.meta.changes ?? 0 } });
  return c.json({ ok: true });
});

// ---------- 管理員 ----------

// ---------- 加密金鑰（換金鑰後把舊資料重新加密）----------

app.get("/admin/keys", requireAdmin, async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT key_version, COUNT(*) AS n FROM accounts GROUP BY key_version`).all<{ key_version: string; n: number }>();
  const current = await currentKeyVersion(c.env);
  const known = new Set((await keyring(c.env)).keys.keys());
  const vapid = await vapidKeyVersion(c.env);
  // 推播私鑰也算：它還在用舊金鑰時，不能刪掉舊金鑰（否則推播全部失效）
  return c.json({
    current, versions: results.map((v) => ({ ...v, readable: known.has(v.key_version) })),
    push_key_stale: !!vapid && vapid !== current, push_key_readable: !vapid || known.has(vapid),
  });
});

// 每次最多重新加密 25 筆（免費方案每次請求的 CPU 有限），網頁會一直呼叫到 remaining = 0
app.post("/admin/rekey", requireAdmin, async (c) => {
  requireSudo(c);
  // 游標：解不開的那幾筆會留在原地，下一次從這批最後一筆之後繼續，不會一直卡在同一批
  const body = await c.req.json<{ after?: string }>().catch(() => ({} as { after?: string }));
  const current = await currentKeyVersion(c.env);
  // 只處理金鑰環裡還有舊金鑰的帳號；缺金鑰的另外回報（unreadable），不會讓整批卡住
  const known = JSON.stringify([...(await keyring(c.env)).keys.keys()]);
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM accounts WHERE key_version != ? AND key_version IN (SELECT value FROM json_each(?)) AND id > ? ORDER BY id LIMIT 25`,
  ).bind(current, known, String(body.after || "")).all<AccountRow>();
  const stmts = [];
  let failed = 0;
  for (const a of results) {
    try {
      const enc = await encryptSecret(c.env, a.id, a.owner_id, await decryptSecret(c.env, a));
      stmts.push(c.env.DB.prepare(`UPDATE accounts SET secret_ct = ?, iv = ?, key_version = ? WHERE id = ? AND key_version = ?`)
        .bind(enc.secret_ct, enc.iv, enc.key_version, a.id, a.key_version));
    } catch {
      failed++; // 資料損壞：跳過這筆，其他照常重新加密
    }
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  let pushKeyFailed = false;
  await rekeyVapid(c.env).catch(() => { pushKeyFailed = true; });
  const left = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n, SUM(key_version NOT IN (SELECT value FROM json_each(?))) AS unreadable FROM accounts WHERE key_version != ?`,
  ).bind(known, current).first<{ n: number; unreadable: number | null }>();
  if (stmts.length) {
    await audit(c.env, { actor_user_id: c.get("user").id, owner_user_id: null, actor_type: "user", event: "instance.rekey", outcome: "ok", ...reqInfo(c), detail: { count: stmts.length, failed, to: current } });
  }
  return c.json({ done: stmts.length, failed, unreadable: left?.unreadable ?? 0, push_key_failed: pushKeyFailed, remaining: left?.n ?? 0, current,
    scanned: results.length, next: results.at(-1)?.id ?? null });
});

app.get("/admin/users", requireAdmin, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.display_name, u.role, u.created_at, u.disabled_at,
            (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
            (SELECT COUNT(*) FROM accounts a WHERE a.owner_id = u.id) AS accounts
       FROM users u ORDER BY u.created_at`,
  ).all();
  const { results: invites } = await c.env.DB.prepare(
    `SELECT id, kind, role, note, target_user_id, created_at, expires_at FROM invites WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at DESC`,
  ).bind(now()).all();
  return c.json({ users: results, invites });
});

app.post("/admin/invites", requireAdmin, async (c) => {
  requireSudo(c);
  const user = c.get("user");
  const body = await c.req.json<{ kind?: "join" | "recovery"; note?: string; target_user_id?: string; role?: "admin" | "user" }>();
  const kind = body.kind === "recovery" ? "recovery" : "join";
  if (kind === "recovery") {
    const t = await c.env.DB.prepare(`SELECT id FROM users WHERE id = ?`).bind(String(body.target_user_id || "")).first();
    if (!t) throw new HttpError(400, "User not found", "invalid_user");
  }
  const token = b64url(randomBytes(24));
  const id = randomId();
  await c.env.DB.prepare(
    `INSERT INTO invites (id, token_hash, kind, role, target_user_id, note, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, await sha256hex(token), kind, body.role === "admin" ? "admin" : "user", kind === "recovery" ? body.target_user_id : null,
    String(body.note || "").slice(0, 60) || null, user.id, now(), now() + (kind === "recovery" ? 3600 : 86400)).run();
  const target = kind === "recovery" ? String(body.target_user_id) : null;
  await audit(c.env, { actor_user_id: user.id, owner_user_id: target, actor_type: "user", event: "invite.create", outcome: "ok", ...reqInfo(c), detail: { kind, note: body.note } });
  if (target) c.executionCtx.waitUntil(notifyUser(c.env, target, (tx) => ({ ...tx.recoveryInvite(), url: "/settings" })));
  return c.json({ id, url: `${c.env.ORIGIN}/invite#${token}` }, 201);
});

app.delete("/admin/invites/:id", requireAdmin, async (c) => {
  const r = await c.env.DB.prepare(`UPDATE invites SET expires_at = ? WHERE id = ? AND used_at IS NULL RETURNING target_user_id`)
    .bind(now() - 1, c.req.param("id")).first<{ target_user_id: string | null }>();
  if (r) {
    await audit(c.env, { actor_user_id: c.get("user").id, owner_user_id: r.target_user_id, actor_type: "user", event: "invite.revoke", outcome: "ok", ...reqInfo(c) });
  }
  return c.json({ ok: true });
});

app.post("/admin/users/:id/disable", requireAdmin, async (c) => {
  requireSudo(c);
  const id = c.req.param("id");
  if (id === c.get("user").id) throw new HttpError(400, "You cannot disable yourself", "cannot_disable_self");
  const { disabled: d } = await c.req.json<{ disabled?: unknown }>();
  const disabled = optionalBool(d, "disabled");
  if (disabled === undefined) throw new HttpError(400, "disabled must be true or false", "bad_request");
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET disabled_at = ? WHERE id = ?`).bind(disabled ? now() : null, id),
    ...(disabled ? [
      c.env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`).bind(now(), id),
      c.env.DB.prepare(`DELETE FROM push_subs WHERE user_id = ?`).bind(id),
    ] : []),
  ]);
  await audit(c.env, { actor_user_id: c.get("user").id, owner_user_id: id, actor_type: "user", event: disabled ? "user.disable" : "user.enable", outcome: "ok", ...reqInfo(c), detail: { user: id } });
  return c.json({ ok: true });
});

app.patch("/admin/users/:id", requireAdmin, async (c) => {
  requireSudo(c);
  const id = c.req.param("id");
  if (id === c.get("user").id) throw new HttpError(400, "You cannot change your own role", "cannot_change_self");
  const { role } = await c.req.json<{ role?: string }>();
  if (role !== "admin" && role !== "user") throw new HttpError(400, "role must be admin or user", "invalid_role");
  const r = await c.env.DB.prepare(`UPDATE users SET role = ? WHERE id = ?`).bind(role, id).run();
  if (r.meta.changes !== 1) throw new HttpError(404, "User not found", "invalid_user");
  await audit(c.env, { actor_user_id: c.get("user").id, owner_user_id: id, actor_type: "user", event: "user.role", outcome: "ok", ...reqInfo(c), detail: { user: id, role } });
  return c.json({ ok: true });
});

/** 刪除使用者和他的所有資料（帳號、連線、分享、Passkey）。要先停用，避免誤刪 */
app.delete("/admin/users/:id", requireAdmin, async (c) => {
  requireSudo(c);
  const id = c.req.param("id");
  if (id === c.get("user").id) throw new HttpError(400, "You cannot delete yourself", "cannot_delete_self");
  const u = await c.env.DB.prepare(`SELECT display_name, disabled_at FROM users WHERE id = ?`).bind(id).first<{ display_name: string; disabled_at: number | null }>();
  if (!u) throw new HttpError(404, "User not found", "invalid_user");
  if (!u.disabled_at) throw new HttpError(400, "Disable the user before deleting them", "disable_first");
  const { results: conns } = await c.env.DB.prepare(`SELECT id FROM connections WHERE user_id = ? AND kind = 'oauth'`).bind(id).all<{ id: string }>();
  await revokeOauthGrants(c.env, id, conns.map((x) => x.id));
  const mine = `(SELECT id FROM connections WHERE user_id = ?1)`;
  const owned = `(SELECT id FROM accounts WHERE owner_id = ?1)`;
  const db = c.env.DB;
  await db.batch([
    db.prepare(`DELETE FROM approval_grants WHERE owner_id = ?1 OR connection_id IN ${mine}`).bind(id),
    db.prepare(`DELETE FROM approvals WHERE owner_id = ?1 OR connection_id IN ${mine}`).bind(id),
    db.prepare(`DELETE FROM connection_accounts WHERE connection_id IN ${mine} OR account_id IN ${owned}`).bind(id),
    db.prepare(`DELETE FROM connections WHERE user_id = ?1`).bind(id),
    db.prepare(`DELETE FROM shares WHERE grantee_id = ?1 OR account_id IN ${owned}`).bind(id),
    db.prepare(`DELETE FROM accounts WHERE owner_id = ?1`).bind(id),
    db.prepare(`DELETE FROM push_subs WHERE user_id = ?1`).bind(id),
    db.prepare(`DELETE FROM sessions WHERE user_id = ?1`).bind(id),
    db.prepare(`DELETE FROM passkeys WHERE user_id = ?1`).bind(id),
    db.prepare(`DELETE FROM invites WHERE target_user_id = ?1`).bind(id),
    db.prepare(`DELETE FROM users WHERE id = ?1`).bind(id),
  ]);
  await audit(c.env, { actor_user_id: c.get("user").id, actor_type: "user", event: "user.delete", outcome: "ok", ...reqInfo(c), detail: { user: id, name: u.display_name } });
  return c.json({ ok: true });
});

// ---------- OAuth 同意頁 ----------

async function loadOauthRequest(c: Context<AppEnv>, rid: string) {
  if (!/^[a-z2-7]{24}$/.test(rid)) throw new HttpError(404, "Authorization request expired", "oauth_expired");
  // 授權要求只存在發起授權的瀏覽器 cookie 裡：別人把同意頁連結傳給你，你也無法替他按允許
  const m = (c.req.header("cookie") || "").match(new RegExp(`(?:^|;\\s*)${consentCookie(rid)}=([^;]+)`));
  if (!m) throw new HttpError(403, "Authorization request was started in another browser", "wrong_browser");
  const data = await openConsent<{ authRequest: any; consent: any }>(c.env, rid, m[1]);
  if (data === "expired") throw new HttpError(404, "Authorization request expired", "oauth_expired");
  if (!data) throw new HttpError(403, "Authorization request was started in another browser", "wrong_browser");
  return data;
}

app.get("/oauth/:rid", async (c) => {
  const { consent } = await loadOauthRequest(c, c.req.param("rid"));
  return c.json({ consent });
});

app.post("/oauth/:rid", async (c) => {
  const user = c.get("user");
  const rid = c.req.param("rid");
  const body = await c.req.json<{ approve: unknown; name?: string; all?: boolean; account_ids?: string[] }>();
  if (typeof body.approve !== "boolean") throw new HttpError(400, "approve must be true or false", "bad_request");
  const { authRequest, consent } = await loadOauthRequest(c, rid);
  if (body.approve) {
    // 先檢查（可能要求重新驗證），通過後才把授權要求用掉
    requireSudo(c);
    await assertScope(c.env, user.id, !!body.all, body.account_ids || []);
    if (await tooManyConnections(c.env, user.id, consent.clientId)) {
      throw new HttpError(400, "Too many connections (limit 20)", "connection_limit");
    }
  }
  // 只能用一次：記一筆「已處理」（已登入的人按下按鈕才寫，不怕被灌）
  const taken = await c.env.DB.prepare(
    `INSERT INTO challenges (id, purpose, user_id, challenge, data, expires_at) VALUES (?, 'oauth_done', ?, '', '', ?) ON CONFLICT(id) DO NOTHING RETURNING id`,
  ).bind(`oauth:${rid}`, user.id, now() + consentTtl).first();
  if (!taken) throw new HttpError(404, "Authorization request already handled", "oauth_done");
  c.header("set-cookie", `${consentCookie(rid)}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  if (!body.approve) {
    const redirectTo = authorizationErrorRedirect(authRequest, "access_denied", "The user denied the connection");
    await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "connection.oauth_deny", outcome: "ok", ...reqInfo(c), detail: { client: consent.clientName } });
    return c.json({ redirectTo });
  }
  // 同一個 App 重新連接：取代舊的連線（舊的立刻失效），不會越積越多
  const { results: old } = await c.env.DB.prepare(
    `UPDATE connections SET revoked_at = ? WHERE user_id = ? AND kind = 'oauth' AND oauth_client_id = ? AND revoked_at IS NULL RETURNING id`,
  ).bind(now(), user.id, consent.clientId).all<{ id: string }>();
  c.executionCtx.waitUntil(revokeOauthGrants(c.env, user.id, old.map((o) => o.id)));
  const id = randomId(16);
  const name = String(body.name || consent.clientName || "AI connector").trim().slice(0, 40);
  await c.env.DB.prepare(
    `INSERT INTO connections (id, user_id, kind, name, oauth_client_id, scope_all, created_at) VALUES (?, ?, 'oauth', ?, ?, 0, ?)`,
  ).bind(id, user.id, name, consent.clientId, now()).run();
  await setConnectionAccounts(c.env, user.id, id, !!body.all, body.account_ids || []);
  const { redirectTo } = await c.env.OAUTH_PROVIDER.completeAuthorization({
    request: authRequest, userId: user.id, metadata: { connectionId: id, name }, scope: ["mcp"], props: { connectionId: id },
    revokeExistingGrants: false,
  });
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", connection_id: id, event: "connection.oauth_approve", outcome: "ok", ...reqInfo(c), detail: { client: consent.clientName, redirect: consent.redirectHost } });
  return c.json({ redirectTo });
});
