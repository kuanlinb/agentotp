// 測試用的執行個體：用 Node 內建的 SQLite 當 D1，套用真正的 migrations，直接呼叫路由（不用啟動 Worker）
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import type { Connection, Env } from "../../worker/env";
import { consentCookie, sealConsent } from "../../worker/lib/consent";
import { connectionAccounts, issueCodeForConnection, loadActiveConnection, type IssueOptions } from "../../worker/lib/core";
import { encryptSecret } from "../../worker/lib/crypto";
import { HttpError, now, randomId, sha256hex } from "../../worker/lib/util";
import { app } from "../../worker/routes/app";
import { auth } from "../../worker/routes/auth";
import { COOKIE } from "../../worker/routes/session";

const DIR = "migrations/";
export const MIGRATIONS = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

type Row = Record<string, unknown>;
type Api = (method: string, path: string, body?: unknown, cookie?: string) => Promise<{ status: number; body: any }>;
export interface User { id: string; api: Api; session: (cred?: string, sudo?: boolean) => Promise<Api> }

export function openDb(files = MIGRATIONS) {
  const sqlite = new DatabaseSync(":memory:");
  const migrate = (list: string[]) => { for (const f of list) sqlite.exec(readFileSync(DIR + f, "utf8")); };
  migrate(files);
  // 固定兩個請求交錯的順序，不靠時間：第一個符合的敘述（或含有它的 batch）執行之前，先做完另一件事
  let hook: { match: RegExp; run: () => unknown; done: boolean } | null = null;
  const interleave = (match: RegExp, run: () => unknown) => (hook = { match, run, done: false });
  const before = async (stmts: string[]) => {
    const h = hook;
    if (!h || h.done || !stmts.some((s) => h.match.test(s))) return;
    h.done = true;
    await h.run();
  };
  const prepare = (sql: string, args: unknown[] = []) => {
    const run = () => {
      const st = sqlite.prepare(sql);
      const vals = args.map((v) => (typeof v === "boolean" ? Number(v) : v)) as (string | number | null)[];
      // ?1 這種編號參數要用名稱綁定
      const bound = /\?\d/.test(sql) ? [Object.fromEntries(vals.map((v, i) => [`?${i + 1}`, v]))] : vals;
      const results = st.all(...(bound as [])) as Row[];
      return { results, success: true, meta: { changes: Number((sqlite.prepare("SELECT changes() AS n").get() as Row).n) } };
    };
    const text = `${sql} ${JSON.stringify(args)}`;
    const hooked = async () => { await before([text]); return run(); };
    return {
      bind: (...a: unknown[]) => prepare(sql, a),
      all: hooked,
      run: hooked,
      first: async () => (await hooked()).results[0] ?? null,
      sync: run,
      text,
    };
  };
  const db = {
    prepare: (sql: string) => prepare(sql),
    batch: async (stmts: ReturnType<typeof prepare>[]) => {
      await before(stmts.map((s) => s.text));
      sqlite.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.sync());
        sqlite.exec("COMMIT");
        return out;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return { db, sqlite, migrate, interleave };
}

const ROOT = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64url");
export const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const REQ = { ip: "192.0.2.1", ua: "test", country: null, city: null, network: null };

export function newInstance() {
  const { db, sqlite, interleave } = openDb();
  const env = {
    DB: db, AGENTOTP_SECRET: ROOT, ORIGIN: "https://otp.test", RP_ID: "otp.test", RP_NAME: "AgentOTP",
    OAUTH_PROVIDER: { listUserGrants: async () => ({ items: [] }), completeAuthorization: async () => ({ redirectTo: "" }) },
  } as unknown as Env;
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const web = new Hono();
  web.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.code, message: e.message }, e.status as 400) : c.json({ error: "internal", message: String(e) }, 500)));
  web.route("/auth", auth as unknown as Hono);
  web.route("/app-api", app as unknown as Hono);

  const one = (sql: string, ...a: (string | number | null)[]) => sqlite.prepare(sql).get(...a) as Record<string, any> | undefined;
  const all = (sql: string, ...a: (string | number | null)[]) => sqlite.prepare(sql).all(...a) as Record<string, any>[];
  const exec = (sql: string, ...a: (string | number | null)[]) => sqlite.prepare(sql).run(...a);

  /** 使用者 + 一個剛確認過身分的工作階段 */
  async function user(name: string, role = "user"): Promise<User> {
    const id = randomId();
    exec(`INSERT INTO users (id, display_name, role, created_at) VALUES (?, ?, ?, ?)`, id, name, role, now());
    exec(`INSERT INTO passkeys (cred_id, user_id, public_key, name, created_at) VALUES (?, ?, 'x', 'key', ?)`, `cred-${id}`, id, now());
    /** 一台登入中的裝置；sudo = false 是最近沒有確認過身分的 */
    const session: User["session"] = async (cred = `cred-${id}`, sudo = true) => {
      const tok = randomId(32);
      exec(`INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, reauth_at, cred_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        await sha256hex(tok), id, now(), now(), now() + 86400, sudo ? now() : null, cred);
      return async (method, path, body = {}, cookie = "") => {
        const res = await web.request(path, {
          method, headers: { cookie: `${COOKIE}=${tok}; ${cookie}`, "content-type": "application/json", origin: "https://otp.test" },
          body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
        }, env, ctx);
        return { status: res.status, body: await res.json().catch(() => null) };
      };
    };
    return { id, api: await session(), session };
  }

  async function account(ownerId: string, issuer: string, requireApproval = 0) {
    const id = randomId();
    const s = await encryptSecret(env, id, ownerId, SECRET);
    exec(`INSERT INTO accounts (id, owner_id, issuer, label, secret_ct, iv, key_version, algorithm, digits, period, require_approval, created_at, updated_at)
          VALUES (?, ?, ?, 'me', ?, ?, ?, 'SHA1', 6, 30, ?, ?, ?)`, id, ownerId, issuer, s.secret_ct, s.iv, s.key_version, requireApproval, now(), now());
    return id;
  }

  /** 和 REST／MCP 一樣：載入連線、找帳號、要碼。預設不等待 */
  async function ask(connId: string, accountId: string, opts: IssueOptions = {}) {
    const conn = await loadActiveConnection(env, connId);
    if (!conn) return { status: "no_connection" as const };
    const account = (await connectionAccounts(env, conn as Connection)).find((a) => a.id === accountId);
    if (!account) return { status: "no_account" as const };
    return issueCodeForConnection(env, ctx, conn, account, REQ, { waitSeconds: 0, minValiditySeconds: 0, ...opts });
  }

  /** 分享帳號，對方也接受了 */
  async function share(accountId: string, owner: User, friend: User) {
    await owner.api("POST", `/app-api/accounts/${accountId}/shares`, { user_id: friend.id });
    await friend.api("POST", `/app-api/accounts/${accountId}/shares/accept`);
  }

  /** 用 OAuth 連接同一個 App；clientDomain：用網址當 id 的 App */
  async function connectApp(api: Api, accountId: string, clientDomain?: string) {
    const rid = randomId(24);
    const cookie = `${consentCookie(rid)}=${await sealConsent(env, rid, { authRequest: {}, consent: { clientId: "app", clientName: "App", clientDomain } })}`;
    return api("POST", `/app-api/oauth/${rid}`, { approve: true, account_ids: [accountId] }, cookie);
  }

  return { env, ctx, web, one, all, exec, user, account, ask, share, connectApp, interleave };
}
type Instance = ReturnType<typeof newInstance>;

/** 還在等擁有者允許的要求的 id */
export function pendingId(r: Awaited<ReturnType<Instance["ask"]>>) {
  if (r.status !== "pending") throw new Error(`expected pending, got ${r.status}`);
  return r.approval_id;
}

/** 一個使用者、一個要先問的帳號、一個連線 */
export async function withApprovalAccount() {
  const t = newInstance();
  const owner = await t.user("Owner", "admin");
  const accountId = await t.account(owner.id, "MyBank", 1);
  const conn = await owner.api("POST", "/app-api/connections", { name: "agent", account_ids: [accountId] });
  const decide = (id: string, body: unknown) => owner.api("POST", `/app-api/approvals/${id}`, body);
  const approve = (id: string, grant_seconds = 0) => decide(id, { decision: "approve", grant_seconds });
  return { ...t, owner, accountId, connId: conn.body.id as string, decide, approve };
}
