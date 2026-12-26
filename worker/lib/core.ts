// 權限、稽核、限流、驗證碼發放（含審核流程）
import type { AccountRow, Connection, Env } from "../env";
import { base32Decode, hmacKey, totp } from "../../shared/otp";
import { decryptSecret } from "./crypto";
import type { Cond } from "./db";
import { HttpError, cleanText, now, randomId, type ReqMeta } from "./util";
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

/** cond：寫入的那一刻條件成立才寫；回傳有沒有寫 */
export async function audit(env: Env, e: AuditEntry, [cond, ...binds]: Cond = ["1"]): Promise<boolean> {
  const r = await env.DB.prepare(
    `INSERT INTO audit_log (ts, actor_user_id, owner_user_id, actor_type, connection_id, account_id, event, outcome, ip, ua, country, city, network, detail)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${cond}`,
  ).bind(
    now(), e.actor_user_id ?? null, e.owner_user_id ?? null, e.actor_type, e.connection_id ?? null,
    e.account_id ?? null, e.event, e.outcome, e.ip ?? null, e.ua ?? null,
    e.country ?? null, e.city ?? null, e.network ?? null,
    e.detail === undefined ? null : JSON.stringify(e.detail), ...binds,
  ).run();
  return r.meta.changes === 1;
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

// 和 visibleAccounts、connectionAccounts 同一套規則的 SQL 條件，給「寫入的那一刻還要成立」的檢查用。
// c 是連線、a 是帳號、o 是帳號擁有者
export const VISIBLE_TO_CONNECTION = `(a.owner_id = c.user_id OR (o.disabled_at IS NULL AND EXISTS (
  SELECT 1 FROM shares s WHERE s.account_id = a.id AND s.grantee_id = c.user_id AND s.accepted_at IS NOT NULL)))`;
export const IN_CONNECTION_SCOPE = `((c.scope_all = 1 AND a.owner_id = c.user_id) OR EXISTS (
  SELECT 1 FROM connection_accounts ca WHERE ca.connection_id = c.id AND ca.account_id = a.id))`;

/** 連線看得到的帳號：連線擁有者看得到的帳號，再縮小到連線被指定的帳號 */
export async function connectionAccounts(env: Env, conn: Pick<Connection, "id" | "user_id" | "scope_all">): Promise<VisibleAccount[]> {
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
  /** 只核准一次時沒有這一欄：擁有者按一次允許，只給一組碼 */
  next_code?: string;
}

/** minValiditySeconds：剩下的秒數不夠就等到下一組碼開始（只花等待時間，不吃 CPU） */
export async function computeCode(env: Env, a: AccountRow, minValiditySeconds = 0) {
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
  /** 上一次回傳的 approval_id：重試時就算理由換了說法，也對得到同一個要求 */
  approvalId?: string;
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

/** 壓成一行、去掉看不見的字元。超過 200 字要拒絕：截短的話，開頭相同的兩個理由會變成同一個要求 */
export function cleanReason(v: unknown): string | null {
  const s = typeof v === "string" ? cleanText(v, Infinity) : "";
  if ([...s].length > 200) throw new HttpError(400, "reason must be at most 200 characters", "invalid_argument");
  return s || null;
}

/**
 * 作廢「一段時間內不用再問」的授權，以及等待中、已核准但還沒用掉的要求（回傳 batch 用的兩個敘述）。
 * where 是 approval_grants 和 approvals 都有的欄位：owner_id、connection_id、account_id。
 */
export function dropApprovals(env: Env, where: string, ...binds: unknown[]) {
  return [
    env.DB.prepare(`UPDATE approval_grants SET revoked_at = ? WHERE revoked_at IS NULL AND (${where})`).bind(now(), ...binds),
    env.DB.prepare(`UPDATE approvals SET status = 'expired' WHERE status IN ('pending', 'approved') AND (${where})`).bind(...binds),
  ];
}

const accountName = (a: { issuer: string; label: string }) => `${a.issuer}${a.label ? ` (${a.label})` : ""}`;

/** agent 拿碼：限流、審核、稽核都在這裡 */
export async function issueCodeForConnection(
  env: Env, ctx: ExecutionContext, conn: Connection, account: VisibleAccount, req: ReqMeta, opts: IssueOptions = {},
): Promise<IssueResult> {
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
  // 給碼的那一刻設定可能剛改過：連線或帳號沒了就停，其他的照新的規則再走一次（不再等，最多三次）
  for (let i = 0; i < 3; i++) {
    const r = await tryIssue(env, ctx, conn, account, req, i ? { ...opts, waitSeconds: 0 } : opts, started);
    if (r) return r;
    const fresh = await loadActiveConnection(env, conn.id);
    const current = fresh && (await connectionAccounts(env, fresh)).find((a) => a.id === account.id);
    if (!current) {
      await auditDenied(env, conn, account.owner_id, account.id, req, fresh ? "removed_while_waiting" : "revoked_while_waiting");
      throw fresh
        ? new HttpError(404, "The owner removed this account from the connection while you were waiting. Do not retry; tell the user.", "not_found")
        : new HttpError(401, "The owner revoked this connection while you were waiting. Do not retry; tell the user.", "invalid_token");
    }
    conn = fresh;
    account = current;
  }
  throw new HttpError(409, "The settings for this account keep changing. Try again in a few seconds.", "settings_changed");
}

const USABLE_GRANT = `SELECT id FROM approval_grants WHERE connection_id = ? AND account_id = ? AND owner_id = ? AND expires_at > ? AND revoked_at IS NULL`;

/**
 * 寫下「已給碼」的那一刻還要成立的條件：連線有效、帳號還在範圍內，而且不用允許，或這次用的允許還算數。
 * 等擁有者按允許、或等下一組碼，最多要幾十秒，這中間都可能改過
 */
function stillAllowed(conn: Connection, account: VisibleAccount, approvedBy: string | null, grantId: string | null): Cond {
  const t = now();
  return [
    `EXISTS (SELECT 1 FROM connections c JOIN users u ON u.id = c.user_id JOIN accounts a ON a.id = ? JOIN users o ON o.id = a.owner_id
      WHERE c.id = ? AND c.revoked_at IS NULL AND (c.expires_at IS NULL OR c.expires_at >= ?) AND u.disabled_at IS NULL
        AND ${VISIBLE_TO_CONNECTION} AND ${IN_CONNECTION_SCOPE}
        AND ((a.require_approval = 0 AND c.always_ask = 0)
          OR (CASE WHEN a.require_approval THEN a.owner_id ELSE c.user_id END = ?
            AND (? IS NULL OR EXISTS (SELECT 1 FROM approval_grants g WHERE g.id = ? AND g.revoked_at IS NULL AND g.expires_at > ?)))))`,
    account.id, conn.id, t, approvedBy, grantId, grantId, t,
  ];
}

/** 照目前的設定走一次：要允許的先拿到允許，算出碼，最後寫下紀錄才算給。設定剛好改了就回傳 null */
async function tryIssue(
  env: Env, ctx: ExecutionContext, conn: Connection, account: VisibleAccount, req: ReqMeta, opts: IssueOptions, started: number,
): Promise<IssueResult | null> {
  const base = {
    actor_user_id: conn.user_id, owner_user_id: account.owner_id, actor_type: "connection" as const,
    connection_id: conn.id, account_id: account.id, event: "code.issue", ...req,
  };
  let grantId: string | null = null;
  let approvalId: string | null = null;
  // 誰來核准：帳號開了審核就是帳號擁有者；只是連線開了「一律要審核」就是連線主人自己
  // （被分享者替自己的 AI 把關，不應該去吵帳號擁有者）。核准、授權都要是這個人給的才算
  const approver = account.require_approval ? account.owner_id : conn.user_id;
  if (account.require_approval || conn.always_ask) {
    // 先用掉已核准的那一次（核准時若同時給了限時授權，這筆也要消耗掉，不然取消授權後還能多拿一次）。
    // 帶著 approval_id 的只認那一個要求，理由換了說法也算；沒帶的才看理由，只用擁有者看到的那個理由得到的核准
    const consumed = await env.DB.prepare(
      `UPDATE approvals SET status = 'consumed' WHERE id = (
         SELECT id FROM approvals WHERE connection_id = ? AND account_id = ? AND owner_id = ? AND status = 'approved' AND expires_at > ?
            AND ${opts.approvalId ? "id = ?" : "reason IS ?"} ORDER BY created_at LIMIT 1) AND status = 'approved' RETURNING id`,
    ).bind(conn.id, account.id, approver, now(), opts.approvalId || cleanReason(opts.reason)).first<{ id: string }>();
    const findGrant = () => env.DB.prepare(`${USABLE_GRANT} LIMIT 1`).bind(conn.id, account.id, approver, now()).first<{ id: string }>();
    const grant = consumed ? null : await findGrant();
    if (consumed) {
      approvalId = consumed.id;
    } else if (grant) {
      grantId = grant.id;
    } else {
      const decision = await waitForApproval(env, ctx, conn, account, approver, req, opts);
      if (!decision) return null;
      // 等待中，擁有者允許了同一個連線的另一個要求，並選了「一段時間內不用再問」：這個要求也在範圍內
      const covered = decision.status === "pending" ? await findGrant() : null;
      if (covered) {
        grantId = covered.id;
      } else if (decision.status !== "approved") {
        // 等待中只在第一次送出要求時記（approval.request）；被拒絕才記一筆 code.issue
        if (decision.status === "denied" || decision.status === "quota") {
          await audit(env, { ...base, outcome: "denied", detail: decision.status === "quota" ? { reason: "approval_quota" } : { approval_id: decision.id } });
        }
        if (decision.status === "denied") return { status: "denied", message: "The owner denied this request. Do not retry: requests for this account are denied automatically for the next 5 minutes. Tell the user it was denied and ask whether to try again later." };
        if (decision.status === "quota") return { status: "denied", message: "This connection has reached today's limit of 30 approval requests. Do not retry today; tell the user." };
        return {
          status: "pending", approval_id: decision.id, retry_after: 10,
          message: pendingMessage(account.issuer, await hasPushDevice(env, approver), env.ORIGIN),
        };
      } else {
        approvalId = decision.id;
      }
    }
  }
  // 核准一次只給一個碼：快到期的那個可能來不及輸入，又要再問一次
  const { next_code, ...result } = await computeCode(env, account, opts.minValiditySeconds ?? (approvalId ? 10 : undefined));
  const released = await audit(env, {
    ...base, outcome: "ok", ...(approvalId ? { detail: { approval_id: approvalId } } : grantId && { detail: { grant_id: grantId } }),
  }, stillAllowed(conn, account, approvalId || grantId ? approver : null, grantId));
  if (!released) return null;
  // 帳號擁有者剛按過核准就不用再通知；核准的是被分享者時，擁有者還是要收到取碼通知
  if (account.notify_access && !(approvalId && approver === account.owner_id)) ctx.waitUntil(notifyAccess(env, conn, account).catch((e) => console.error("notifyAccess", (e as Error).message)));
  return {
    status: "ok", result: approvalId ? result : { ...result, next_code }, approval: approvalId ? "approved" : grantId ? "temporary_grant" : "not_required",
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
  const retry = "call again in 10 seconds with the same arguments and this approval_id.";
  return notified
    ? `"${issuer}" needs the owner's approval on their phone. A notification was sent (they can also open ${origin}); ${retry}`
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

/** 送出（或加入）一個要求並等它的結果；剛好有了授權、不用再問時回傳 null */
async function waitForApproval(
  env: Env, ctx: ExecutionContext, conn: Connection, account: VisibleAccount, approver: string, req: ReqMeta, opts: IssueOptions,
): Promise<{ status: "approved" | "pending" | "denied" | "quota"; id: string } | null> {
  const same = [conn.id, account.id, approver];
  const reason = cleanReason(opts.reason);
  // 最近 5 分鐘內被拒絕過就直接回拒絕，不看理由：換個說法再要一次不能又吵到擁有者
  const recentDeny = (t: number) => env.DB.prepare(
    `SELECT id FROM approvals WHERE connection_id = ? AND account_id = ? AND owner_id = ? AND status = 'denied' AND decided_at > ? LIMIT 1`,
  ).bind(...same, t - 300).first<{ id: string }>();
  // 帶著 approval_id 的等那一個；沒帶的，同一個理由已經有要求就一起等；理由不同要另外問，擁有者才看得到每一個。
  // approval_id 失效了（過期、用掉）就當成新的要求：同一個理由還在等的可以一起等，已經核准的是給另一次要求的，不能拿來用
  const approvalId = opts.approvalId ?? "";
  const joinable = (t: number) => env.DB.prepare(
    `SELECT id FROM approvals WHERE connection_id = ? AND account_id = ? AND owner_id = ? AND status IN ('pending', 'approved') AND expires_at > ?
        AND (id = ? OR (reason IS ? AND (? = '' OR status = 'pending'))) ORDER BY id = ? DESC, created_at LIMIT 1`,
  ).bind(...same, t, approvalId, reason, approvalId, approvalId).first<{ id: string }>();

  let denied = await recentDeny(now());
  if (denied) return { status: "denied", id: denied.id };
  let pending = await joinable(now());

  if (!pending) {
    // 每個連線每天最多 30 則核准推播：別人的連線灌爆也不會影響你自己的 AI
    if (!(await dailyCounter(env, `approvals:${conn.id}`, 30))) return { status: "quota", id: "" };
    const requester = await env.DB.prepare(`SELECT display_name FROM users WHERE id = ?`).bind(conn.user_id).first<{ display_name: string }>();
    const id = randomId();
    const t = now();
    // 檢查和寫入放在同一個敘述：同時送來的相同要求只會有一筆、只推播一次；剛按下拒絕、或剛給了授權的也不會又冒出一筆
    const ins = await env.DB.prepare(
      `INSERT INTO approvals (id, account_id, owner_id, connection_id, status, created_at, expires_at, ip, ua, reason)
       SELECT ?1, ?2, ?3, ?4, 'pending', ?5, ?6, ?7, ?8, ?9
        WHERE NOT EXISTS (SELECT 1 FROM approvals WHERE connection_id = ?4 AND account_id = ?2 AND owner_id = ?3
          AND (((status = 'pending' OR (status = 'approved' AND ?10 = '')) AND expires_at > ?5 AND reason IS ?9) OR (status = 'denied' AND decided_at > ?5 - 300)))
          AND NOT EXISTS (SELECT 1 FROM approval_grants WHERE connection_id = ?4 AND account_id = ?2 AND owner_id = ?3 AND expires_at > ?5 AND revoked_at IS NULL)`,
    ).bind(id, account.id, approver, conn.id, t, t + APPROVAL_TTL, req.ip, req.ua, reason, approvalId).run();
    if (ins.meta.changes !== 1) {
      denied = await recentDeny(t);
      if (denied) return { status: "denied", id: denied.id };
      pending = await joinable(t);
      if (!pending) return null;
    } else {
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
    pending ??= { id };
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
    if (row?.status === "expired") return null;
    if (row?.status !== "pending") break;
  }
  return { status: "pending", id: pending.id };
}
