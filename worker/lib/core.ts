// 權限、稽核、限流、驗證碼發放（含審核流程）
import type { AccountRow, Connection, Env } from "../env";
import { base32Decode, hmacKey, totp } from "../../shared/otp";
import { decryptSecret } from "./crypto";
import { HttpError, now, randomId, type ReqMeta } from "./util";
import { notifyUser } from "./push";

// ---------- 稽核 ----------

export interface AuditEntry {
  actor_user_id?: string | null;
  owner_user_id?: string | null;
  actor_type: "user" | "connection" | "system";
  connection_id?: string | null;
  account_id?: string | null;
  event: string;
  outcome: "ok" | "denied" | "pending" | "error";
  ip?: string;
  ua?: string;
  country?: string | null;
  city?: string | null;
  network?: string | null;
  detail?: unknown;
}

export async function audit(env: Env, e: AuditEntry) {
  await env.DB.prepare(
    `INSERT INTO audit_log (ts, actor_user_id, owner_user_id, actor_type, connection_id, account_id, event, outcome, ip, ua, country, city, network, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    now(), e.actor_user_id ?? null, e.owner_user_id ?? null, e.actor_type, e.connection_id ?? null,
    e.account_id ?? null, e.event, e.outcome, e.ip ?? null, e.ua ?? null,
    e.country ?? null, e.city ?? null, e.network ?? null,
    e.detail === undefined ? null : JSON.stringify(e.detail),
  ).run();
}

// ---------- 限流 ----------

// 實測：免費方案的 Rate Limiting binding 不會擋（2026-11 正式環境 160 次請求全部放行），
// 所以真正的限制靠 D1 每分鐘計數；記憶體計數先擋掉同一個 isolate 裡的連發，不必每次都寫 D1。
const memCounts = new Map<string, { win: number; count: number }>();

function memOver(key: string, win: number, limit: number): boolean {
  const cur = memCounts.get(key);
  if (!cur || cur.win !== win) {
    if (memCounts.size >= 5000) {
      // 只清掉過期視窗的計數；整張清空會讓攻擊者用大量位址把別人的計數歸零
      for (const [k, v] of memCounts) if (v.win !== win) memCounts.delete(k);
      // 這一分鐘內真的有 5000 個不同來源：新的不記在記憶體（需要的地方另有 D1 計數）
      if (memCounts.size >= 5000) return false;
    }
    memCounts.set(key, { win, count: 1 });
    return false;
  }
  cur.count++;
  return cur.count > limit;
}

/** IPv6 以 /64 為單位（一個使用者通常拿到整個 /64，可以任意換位址） */
export function ipKey(ip: string, prefixGroups = 4): string {
  if (!ip.includes(":")) return ip;
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1];
  // 先把 "::" 展開成完整的 8 段，同一段位址不管怎麼縮寫都得到同一個 key
  const [head, tail = ""] = ip.toLowerCase().split("%")[0].split("::");
  const h = head ? head.split(":") : [], t = ip.includes("::") && tail ? tail.split(":") : [];
  const groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t].map((g) => g.replace(/^0+(?=.)/, ""));
  return groups.slice(0, prefixGroups).join(":") + `::/${prefixGroups * 16}`;
}

/**
 * 每分鐘上限：超過就丟 429。
 * persist=false：只用記憶體計數（不寫 D1，避免被拿來耗盡每日寫入額度）。
 * persist=true：另外寫 D1 計數，只用在「失敗」或「已驗證身分」的路徑；D1 出錯時放行，不讓限流本身造成停擺。
 */
export async function rateLimit(env: Env, binding: RateLimit | undefined, key: string, limitPerMin: number, persist = false) {
  const win = Math.floor(now() / 60);
  const tooMany = () => new HttpError(429, "Too many requests, try again in a minute", "rate_limited");
  if (memOver(key, win, limitPerMin)) throw tooMany();
  if (binding && !(await binding.limit({ key }).catch(() => ({ success: true }))).success) throw tooMany();
  if (!persist) return;
  try {
    const row = await env.DB.prepare(
      `INSERT INTO counters (key, window, count) VALUES (?, ?, 1)
       ON CONFLICT(key, window) DO UPDATE SET count = count + 1 RETURNING count`,
    ).bind(`m:${key}`, win).first<{ count: number }>();
    if ((row?.count ?? 1) > limitPerMin) throw tooMany();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    console.error("rateLimit D1 failed, allowing", (e as Error).message);
  }
}

/** 嚴格的每日上限（D1 計數），回傳是否還在上限內 */
export async function dailyCounter(env: Env, key: string, limit: number): Promise<boolean> {
  const day = Math.floor(now() / 86400);
  const row = await env.DB.prepare(
    `INSERT INTO counters (key, window, count) VALUES (?, ?, 1)
     ON CONFLICT(key, window) DO UPDATE SET count = count + 1 RETURNING count`,
  ).bind(key, day).first<{ count: number }>();
  return (row?.count ?? 1) <= limit;
}

// ---------- 權限 ----------

export interface VisibleAccount extends AccountRow {
  owner_name: string;
  shared_with_me: number;
}

/** 使用者看得到的帳號：自己的 + 別人分享給我、我已接受的（擁有者被停用時，他分享出去的帳號一起凍結） */
export async function visibleAccounts(env: Env, userId: string): Promise<VisibleAccount[]> {
  const { results } = await env.DB.prepare(
    `SELECT a.*, u.display_name AS owner_name, 0 AS shared_with_me
       FROM accounts a JOIN users u ON u.id = a.owner_id WHERE a.owner_id = ?1
     UNION ALL
     SELECT a.*, u.display_name AS owner_name, 1 AS shared_with_me
       FROM shares s JOIN accounts a ON a.id = s.account_id JOIN users u ON u.id = a.owner_id
      WHERE s.grantee_id = ?1 AND s.accepted_at IS NOT NULL AND u.disabled_at IS NULL
     ORDER BY issuer COLLATE NOCASE, label COLLATE NOCASE`,
  ).bind(userId).all<VisibleAccount>();
  return results;
}

/** 連線看得到的帳號：連線擁有者看得到的帳號，再縮小到連線被指定的帳號 */
export async function connectionAccounts(env: Env, conn: Connection): Promise<VisibleAccount[]> {
  const all = await visibleAccounts(env, conn.user_id);
  const { results } = await env.DB.prepare(`SELECT account_id FROM connection_accounts WHERE connection_id = ?`)
    .bind(conn.id).all<{ account_id: string }>();
  const allowed = new Set(results.map((r) => r.account_id));
  // 「全部」= 自己擁有的帳號（含之後新增的）；別人分享的帳號一定要明確勾選
  return all.filter((a) => allowed.has(a.id) || (conn.scope_all && a.owner_id === conn.user_id));
}

export async function loadActiveConnection(env: Env, connectionId: string): Promise<Connection | null> {
  const c = await env.DB.prepare(`SELECT * FROM connections WHERE id = ?`).bind(connectionId).first<Connection>();
  if (!c || c.revoked_at || (c.expires_at && c.expires_at < now())) return null;
  const user = await env.DB.prepare(`SELECT disabled_at FROM users WHERE id = ?`).bind(c.user_id).first<{ disabled_at: number | null }>();
  if (!user || user.disabled_at) return null;
  return c;
}

export async function touchConnection(env: Env, c: Connection, ip: string) {
  if (c.last_used_at && now() - c.last_used_at < 300) return; // 最多每 5 分鐘寫一次
  await env.DB.prepare(`UPDATE connections SET last_used_at = ?, last_ip = ? WHERE id = ?`).bind(now(), ip, c.id).run();
}

export function findAccount<T extends { id: string; issuer: string; label: string }>(accounts: T[], query: string): T {
  const q = (query || "").trim().toLowerCase();
  if (!q) throw new HttpError(400, "query is required", "invalid_query");
  const byId = accounts.find((a) => a.id === q);
  if (byId) return byId;
  const names = (list: T[]) => list.map((a) => `${a.issuer} (${a.label})`).join(", ") || "(none)";
  const matches = accounts.filter((a) => a.issuer.toLowerCase().includes(q) || a.label.toLowerCase().includes(q));
  if (!matches.length) throw new HttpError(404, `No account matches "${query}" among the accounts this connection may use: ${names(accounts)}. If the user has it, they can add it to this connection under AI connections.`, "not_found");
  if (matches.length === 1) return matches[0];
  const exact = matches.filter((a) => a.issuer.toLowerCase() === q || a.label.toLowerCase() === q);
  if (exact.length === 1) return exact[0];
  throw new HttpError(409, `"${query}" matches several accounts; use an account id or a more specific name: ${matches.map((a) => `${a.id}=${a.issuer} (${a.label})`).join(", ")}`, "ambiguous");
}

/** 被擋下的取碼（限流、上限、找不到帳號）：每個連線每分鐘最多記一筆，避免被灌爆 */
export async function auditDenied(env: Env, conn: Connection, ownerId: string | null, accountId: string | null, req: ReqMeta, reason: string) {
  try {
    const win = Math.floor(now() / 60);
    const row = await env.DB.prepare(
      `INSERT INTO counters (key, window, count) VALUES (?, ?, 1)
       ON CONFLICT(key, window) DO UPDATE SET count = count + 1 RETURNING count`,
    ).bind(`denylog:${conn.id}`, win).first<{ count: number }>();
    if ((row?.count ?? 1) > 1) return;
    await audit(env, {
      actor_user_id: conn.user_id, owner_user_id: ownerId ?? conn.user_id, actor_type: "connection", connection_id: conn.id,
      account_id: accountId, event: "code.issue", outcome: "denied", ...req, detail: { reason },
    });
  } catch (e) {
    console.error("auditDenied failed", (e as Error).message);
  }
}

// ---------- 稽核可見範圍 ----------

/** 共用帳號上會公開給所有共用者的事件：只有「取用」相關，不含改名、分享名單等 */
export const SHARED_ACCESS_EVENTS = `('code.issue', 'code.view', 'code.copy', 'approval.request', 'approval.approve', 'approval.deny', 'account.export')`;

// ---------- 驗證碼 ----------

export interface CodeResult {
  account_id: string;
  issuer: string;
  label: string;
  code: string;
  expires_in: number;
  period: number;
  next_code: string;
}

/** minValiditySeconds：剩下的秒數不夠就等到下一組碼開始（只花等待時間，不吃 CPU） */
export async function computeCode(env: Env, a: AccountRow, minValiditySeconds = 0): Promise<CodeResult> {
  const secret = await hmacKey(base32Decode(await decryptSecret(env, a)), a.algorithm);
  const p = { algorithm: a.algorithm, digits: a.digits, period: a.period };
  const left = (t: number) => a.period - (Math.floor(t / 1000) % a.period);
  const need = Math.min(Math.max(0, Math.floor(minValiditySeconds)), 20, a.period - 1);
  if (need && left(Date.now()) < need) await new Promise((r) => setTimeout(r, left(Date.now()) * 1000 - (Date.now() % 1000) + 50));
  const t = Date.now();
  const [code, next] = await Promise.all([totp(secret, p, t), totp(secret, p, t + a.period * 1000)]);
  return {
    account_id: a.id, issuer: a.issuer, label: a.label, code, next_code: next, period: a.period,
    expires_in: left(t),
  };
}

export interface IssueOptions {
  /** AI 自己說的取碼理由（不可信，只給擁有者參考） */
  reason?: string;
  /** 等擁有者審核最多幾秒（0–25，預設 20） */
  waitSeconds?: number;
  /** 至少還要有效幾秒（0–20） */
  minValiditySeconds?: number;
}

/** not_required：帳號不用允許；approved：擁有者剛按了允許；temporary_grant：在擁有者給的一段允許時間內 */
export type ApprovalState = "not_required" | "approved" | "temporary_grant";

export type IssueResult =
  | { status: "ok"; result: CodeResult; approval: ApprovalState; waited_seconds: number }
  | { status: "pending"; approval_id: string; retry_after: number; message: string }
  | { status: "denied"; message: string };

/** 去掉控制字元、壓成一行、最多 200 字 */
export function cleanReason(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 200) : null;
}

const accountName = (a: { issuer: string; label: string }) => `${a.issuer}${a.label ? ` (${a.label})` : ""}`;

/** agent 拿碼：限流、審核、稽核都在這裡 */
export async function issueCodeForConnection(
  env: Env, ctx: ExecutionContext, conn: Connection, account: VisibleAccount, req: ReqMeta, opts: IssueOptions = {},
): Promise<IssueResult> {
  const base = {
    actor_user_id: conn.user_id, owner_user_id: account.owner_id, actor_type: "connection" as const,
    connection_id: conn.id, account_id: account.id, ...req,
  };
  try {
    await rateLimit(env, env.CODE_RL, `conn:${conn.id}`, 20, true);
    if (!(await dailyCounter(env, `codes:${conn.id}`, 500))) {
      throw new HttpError(429, "Daily code limit for this connection reached (500)", "rate_limited");
    }
  } catch (e) {
    if (e instanceof HttpError) await auditDenied(env, conn, account.owner_id, account.id, req, e.code);
    throw e;
  }

  const started = Date.now();
  let grantId: string | null = null;
  let justApproved = false;
  // 誰來核准：帳號開了審核就是帳號擁有者；只是連線開了「一律要審核」就是連線主人自己
  // （被分享者替自己的 AI 把關，不應該去吵帳號擁有者）。核准、授權都要是這個人給的才算
  const approver = account.require_approval ? account.owner_id : conn.user_id;
  if (account.require_approval || conn.always_ask) {
    // 先用掉已核准的那一次（核准時若同時給了限時授權，這筆也要消耗掉，不然取消授權後還能多拿一次）
    const consumed = await env.DB.prepare(
      `UPDATE approvals SET status = 'consumed' WHERE id = (
         SELECT id FROM approvals WHERE connection_id = ? AND account_id = ? AND owner_id = ? AND status = 'approved' AND expires_at > ?
         ORDER BY created_at LIMIT 1) AND status = 'approved' RETURNING id`,
    ).bind(conn.id, account.id, approver, now()).first<{ id: string }>();
    const grant = consumed ? null : await env.DB.prepare(
      `SELECT id FROM approval_grants WHERE connection_id = ? AND account_id = ? AND owner_id = ? AND expires_at > ? AND revoked_at IS NULL LIMIT 1`,
    ).bind(conn.id, account.id, approver, now()).first<{ id: string }>();
    if (consumed) {
      justApproved = true;
    } else if (grant) {
      grantId = grant.id;
    } else {
      const decision = await waitForApproval(env, ctx, conn, account, approver, req, opts);
      if (decision.status !== "approved") {
        // 等待中只在第一次送出要求時記（approval.request）；被拒絕才記一筆 code.issue
        if (decision.status === "denied" || decision.status === "quota") {
          await audit(env, { ...base, event: "code.issue", outcome: "denied", detail: decision.status === "quota" ? { reason: "approval_quota" } : { approval_id: decision.id } });
        }
        if (decision.status === "denied") return { status: "denied", message: "The owner denied this request. Do not retry: requests for this account are denied automatically for the next 5 minutes. Tell the user it was denied and ask whether to try again later." };
        if (decision.status === "quota") return { status: "denied", message: "This connection has reached today's limit of 30 approval requests. Do not retry today; tell the user." };
        return {
          status: "pending", approval_id: decision.id, retry_after: 10,
          message: pendingMessage(account.issuer, await hasPushDevice(env, approver), env.ORIGIN),
        };
      }
      justApproved = true;
    }
  }
  const result = await computeCode(env, account, opts.minValiditySeconds);
  await audit(env, { ...base, event: "code.issue", outcome: "ok", ...(grantId && { detail: { grant_id: grantId } }) });
  // 帳號擁有者剛按過核准就不用再通知；核准的是被分享者時，擁有者還是要收到取碼通知
  if (account.notify_access && !(justApproved && approver === account.owner_id)) ctx.waitUntil(notifyAccess(env, conn, account).catch((e) => console.error("notifyAccess", (e as Error).message)));
  return {
    status: "ok", result, approval: justApproved ? "approved" : grantId ? "temporary_grant" : "not_required",
    waited_seconds: Math.round((Date.now() - started) / 1000),
  };
}

/** 核准人至少有一台裝置開了通知？查不到時當成沒有（寧可叫 AI 請使用者自己打開網站） */
export async function hasPushDevice(env: Env, userId: string): Promise<boolean> {
  try {
    return !!(await env.DB.prepare(`SELECT 1 AS x FROM push_subs WHERE user_id = ? LIMIT 1`).bind(userId).first());
  } catch {
    return false;
  }
}

/**
 * 等待核准時給 AI 的說明（只有文字，回傳欄位不變）。
 * 核准人沒有任何裝置開通知時不能說「已送出通知」：AI 會叫使用者看手機，結果什麼都沒有。
 */
export function pendingMessage(issuer: string, notified: boolean, origin: string): string {
  const retry = "call again in 10 seconds with the same arguments.";
  return notified
    ? `"${issuer}" needs the owner's approval on their phone. A notification was sent; ${retry}`
    : `"${issuer}" needs the owner's approval, but the owner has no device with notifications turned on, so no notification was sent. ` +
      `Tell the user to open ${origin} and allow the request shown at the top of the vault; then ${retry}`;
}

/** 取碼通知：同一個連線、同一個帳號，10 分鐘內最多通知一次 */
async function notifyAccess(env: Env, conn: Connection, account: VisibleAccount) {
  const row = await env.DB.prepare(
    `INSERT INTO counters (key, window, count) VALUES (?, ?, 1)
     ON CONFLICT(key, window) DO UPDATE SET count = count + 1 RETURNING count`,
  ).bind(`notify:${conn.id}:${account.id}`, Math.floor(now() / 600)).first<{ count: number }>();
  if ((row?.count ?? 1) > 1) return;
  const requester = await env.DB.prepare(`SELECT display_name FROM users WHERE id = ?`).bind(conn.user_id).first<{ display_name: string }>();
  await notifyUser(env, account.owner_id, (tx) => ({
    ...tx.accessed(requester?.display_name ?? tx.someone, conn.name, accountName(account)),
    url: "/activity",
    tag: `access-${conn.id}-${account.id}`,
  }));
}

const APPROVAL_TTL = 300;
const DEFAULT_WAIT_S = 20;

async function waitForApproval(
  env: Env, ctx: ExecutionContext, conn: Connection, account: VisibleAccount, approver: string, req: ReqMeta, opts: IssueOptions,
): Promise<{ status: "approved" | "pending" | "denied" | "quota"; id: string }> {
  const t = now();
  let pending = await env.DB.prepare(
    `SELECT id FROM approvals WHERE connection_id = ? AND account_id = ? AND owner_id = ? AND status = 'pending' AND expires_at > ? LIMIT 1`,
  ).bind(conn.id, account.id, approver, t).first<{ id: string }>();

  if (!pending) {
    // 最近被拒絕的（5 分鐘內）直接回拒絕，不要一直推播
    const denied = await env.DB.prepare(
      `SELECT id FROM approvals WHERE connection_id = ? AND account_id = ? AND owner_id = ? AND status = 'denied' AND decided_at > ? LIMIT 1`,
    ).bind(conn.id, account.id, approver, t - 300).first<{ id: string }>();
    if (denied) return { status: "denied", id: denied.id };

    // 每個連線每天最多 30 則核准推播：別人的連線灌爆也不會影響你自己的 AI
    if (!(await dailyCounter(env, `approvals:${conn.id}`, 30))) return { status: "quota", id: "" };
    const requester = await env.DB.prepare(`SELECT display_name FROM users WHERE id = ?`).bind(conn.user_id).first<{ display_name: string }>();
    const id = randomId();
    await env.DB.prepare(
      `INSERT INTO approvals (id, account_id, owner_id, connection_id, status, created_at, expires_at, ip, ua, reason)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
    ).bind(id, account.id, approver, conn.id, t, t + APPROVAL_TTL, req.ip, req.ua, cleanReason(opts.reason)).run();
    pending = { id };
    await audit(env, {
      actor_user_id: conn.user_id, owner_user_id: account.owner_id, actor_type: "connection", connection_id: conn.id,
      account_id: account.id, event: "approval.request", outcome: "pending", ...req, detail: { approval_id: id },
    });
    ctx.waitUntil(notifyUser(env, approver, (tx) => ({
      ...tx.approval(requester?.display_name ?? tx.someone, conn.name, accountName(account)),
      url: `/approve/${id}`,
      tag: `approval-${id}`,
    })));
  }

  // 等擁有者決定（只花 I/O 時間，不吃 CPU）
  const waitS = Number.isFinite(opts.waitSeconds) ? Math.min(Math.max(0, Math.floor(opts.waitSeconds!)), 25) : DEFAULT_WAIT_S;
  const deadline = Date.now() + waitS * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    const row = await env.DB.prepare(`SELECT status FROM approvals WHERE id = ?`).bind(pending.id).first<{ status: string }>();
    if (row?.status === "denied") return { status: "denied", id: pending.id };
    if (row?.status === "approved") {
      const ok = await env.DB.prepare(`UPDATE approvals SET status = 'consumed' WHERE id = ? AND status = 'approved'`)
        .bind(pending.id).run();
      if (ok.meta.changes === 1) return { status: "approved", id: pending.id };
    }
    if (row?.status !== "pending") break;
  }
  return { status: "pending", id: pending.id };
}
