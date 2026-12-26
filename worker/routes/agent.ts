// 給 AI agent / 自動化程式：REST（/api/v1）和 MCP（/mcp）
import type { Connection, Env } from "../env";
import { HttpError, clientIp, reqMeta } from "../lib/util";
import { APP_NAME, APP_SLUG, APP_VERSION } from "../../shared/brand";
import { auditDenied, cleanReason, connectionAccounts, findAccount, issueCodeForConnection, touchConnection, type IssueOptions, type IssueResult } from "../lib/core";

const NO_STORE = { "cache-control": "no-store" };

export function jsonRes(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE, ...headers } });
}

const publicAccount = (conn: Connection) => (a: { id: string; issuer: string; label: string; require_approval: number; owner_name: string; shared_with_me: number }) =>
  ({ id: a.id, issuer: a.issuer, label: a.label, requires_approval: !!(a.require_approval || conn.always_ask), owner: a.owner_name, shared_with_me: !!a.shared_with_me });

async function getCode(env: Env, ctx: ExecutionContext, conn: Connection, req: Request, query: string, opts: IssueOptions): Promise<IssueResult> {
  const accounts = await connectionAccounts(env, conn);
  let account;
  try {
    account = findAccount(accounts, query);
  } catch (e) {
    // 找不到或名稱太模糊：也留一筆紀錄（可能是 token 被拿去亂試）
    if (e instanceof HttpError) await auditDenied(env, conn, null, null, reqMeta(req), `${e.code}: ${String(query).slice(0, 60)}`);
    throw e;
  }
  return issueCodeForConnection(env, ctx, conn, account, reqMeta(req), opts);
}

/** REST 和 MCP 共用的回傳格式 */
function codeBody(r: Exclude<IssueResult, { status: "denied" }>) {
  if (r.status === "ok") return { status: "ok" as const, ...r.result, approval: r.approval, waited_seconds: r.waited_seconds };
  return { status: "pending_approval" as const, approval_id: r.approval_id, retry_after_seconds: r.retry_after, message: r.message };
}

/** 選填的整數參數：沒給是 undefined，給了就要在範圍內 */
function intArg(v: unknown, name: string, max: number): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > max) {
    throw new HttpError(400, `${name} must be an integer from 0 to ${max}`, "invalid_argument");
  }
  return n;
}

function issueOptions(args: Record<string, unknown>): IssueOptions {
  if (args.reason !== undefined && typeof args.reason !== "string") throw new HttpError(400, "reason must be a string", "invalid_argument");
  if (args.approval_id !== undefined && typeof args.approval_id !== "string") throw new HttpError(400, "approval_id must be a string", "invalid_argument");
  return {
    reason: cleanReason(args.reason) ?? undefined,
    approvalId: (args.approval_id as string | undefined) || undefined,
    waitSeconds: intArg(args.wait_seconds, "wait_seconds", 25),
    minValiditySeconds: intArg(args.min_validity_seconds, "min_validity_seconds", 20),
  };
}

// ---------- REST ----------

export async function handleRest(req: Request, env: Env, ctx: ExecutionContext, conn: Connection): Promise<Response> {
  const url = new URL(req.url);
  if (req.method !== "GET") return jsonRes({ error: "method_not_allowed", message: "Only GET is supported" }, 405);
  ctx.waitUntil(touchConnection(env, conn, clientIp(req)));
  if (url.pathname === "/api/v1/accounts") {
    return jsonRes({ accounts: (await connectionAccounts(env, conn)).map(publicAccount(conn)) });
  }
  if (url.pathname === "/api/v1/code") {
    const q = url.searchParams;
    const opts = issueOptions({ reason: q.get("reason") ?? undefined, approval_id: q.get("approval_id") ?? undefined, wait_seconds: q.get("wait_seconds") ?? undefined, min_validity_seconds: q.get("min_validity_seconds") ?? undefined });
    const r = await getCode(env, ctx, conn, req, q.get("query") || q.get("account") || "", opts);
    if (r.status === "ok") return jsonRes(codeBody(r));
    if (r.status === "pending") return jsonRes(codeBody(r), 202, { "retry-after": String(r.retry_after) });
    return jsonRes({ error: "denied", message: r.message }, 403);
  }
  return jsonRes({ error: "not_found", message: "No such path" }, 404);
}

// ---------- MCP（Streamable HTTP，無狀態，只回 application/json）----------
// 同時支援新版（2026-07-28：沒有 initialize，每個請求的 _meta 帶版本）和舊版（initialize 握手）

const MODERN = "2026-07-28";
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SUPPORTED = [MODERN, ...LEGACY_VERSIONS];
const M = "io.modelcontextprotocol/";
const SERVER_INFO = { name: APP_SLUG, title: `${APP_NAME} 2FA`, version: APP_VERSION };
const CAPABILITIES = { tools: { listChanged: false } };
const INSTRUCTIONS =
  `${APP_NAME} provides 2FA (TOTP) codes. Call list_2fa_accounts to see the available accounts, then get_2fa_code to get a code. ` +
  "Pass a short reason (for example \"log in to GitHub to deploy\"); the owner sees it when asked to approve. " +
  "If you need time to type the code, set min_validity_seconds and the server waits for a fresh code. " +
  "If status is pending_approval, the owner must tap Allow on their phone; call again with the same arguments plus the approval_id you got, after retry_after_seconds. " +
  "Each approval covers one request for the reason you gave; a new purpose needs its own request. " +
  "If the call fails because the owner denied it, stop: do not retry, tell the user. If the connection is rejected as revoked, stop and ask the user to reconnect.";

const ACCOUNT_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" }, issuer: { type: "string" }, label: { type: "string" },
    requires_approval: { type: "boolean" }, owner: { type: "string" }, shared_with_me: { type: "boolean" },
  },
  required: ["id", "issuer", "label", "requires_approval"],
};

const CODE_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["ok", "pending_approval"], description: "ok: code is ready. pending_approval: call again after retry_after_seconds." },
    account_id: { type: "string" }, issuer: { type: "string" }, label: { type: "string" },
    code: { type: "string" }, next_code: { type: "string", description: "The code after this one. Left out when approval is approved: one approval releases one code" },
    expires_in: { type: "integer", description: "Seconds until code expires" },
    period: { type: "integer" },
    approval_id: { type: "string", description: "Pass this back in approval_id when you call again" },
    retry_after_seconds: { type: "integer" },
    approval: { type: "string", enum: ["not_required", "approved", "temporary_grant"], description: "not_required: no approval needed; approved: the owner just tapped Allow; temporary_grant: within a period the owner allowed earlier" },
    waited_seconds: { type: "integer", description: "How long this call waited for the owner's approval" },
    message: { type: "string" },
  },
  required: ["status"],
};

// 順序固定，方便用戶端快取
const TOOLS = [
  {
    name: "list_2fa_accounts",
    title: "List 2FA accounts",
    description: "List the 2FA accounts this connection can use (id, service name, account name, and whether the owner must approve each code). Pass the id to get_2fa_code when names are similar.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: { type: "object", properties: { accounts: { type: "array", items: ACCOUNT_SCHEMA } }, required: ["accounts"] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_2fa_code",
    title: "Get a 2FA code",
    description:
      "Get the current 2FA code for an account. query can be the account id, service name or account name (case-insensitive, partial match). " +
      "If several accounts match, the call fails and lists their ids; call again with one id. " +
      "Returns code, expires_in (seconds left) and, unless the owner approved just this one request, next_code. " +
      "Some accounts need the owner's approval on their phone: then status is pending_approval; call again with the same arguments plus approval_id after retry_after_seconds.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Account id, service or account name, e.g. github, google" },
        reason: { type: "string", maxLength: 200, description: "Always pass this. Why you need the code, shown to the owner when approval is needed, e.g. \"log in to GitHub to merge PR 12\". Requests without a reason are harder for the owner to allow." },
        approval_id: { type: "string", description: "Only when calling again after pending_approval: the approval_id from that result" },
        wait_seconds: { type: "integer", minimum: 0, maximum: 25, description: "How long to wait for the owner's approval before returning pending_approval (default 20)" },
        min_validity_seconds: { type: "integer", minimum: 0, maximum: 20, description: "Return a code valid for at least this many seconds, waiting for the next one if needed (default 0, or 10 after a one-time approval)" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    outputSchema: CODE_SCHEMA,
    // 不是唯讀：會通知擁有者、用掉一次核准、寫紀錄
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

const rpcError = (id: unknown, code: number, message: string, status = 200, data?: unknown) =>
  jsonRes({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data !== undefined && { data }) } }, status);

/** Mcp-Name 可能是 =?base64?...?= 格式 */
function decodeHeader(v: string | null): string | null {
  const m = v?.match(/^=\?base64\?([A-Za-z0-9+/=]*)\?=$/);
  if (!m) return v;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(m[1]), (ch) => ch.charCodeAt(0)));
  } catch {
    return null;
  }
}

export async function handleMcp(req: Request, env: Env, ctx: ExecutionContext, conn: Connection): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  const pv = req.headers.get("mcp-protocol-version");

  let msg: any;
  try {
    msg = await req.json();
  } catch {
    return rpcError(null, -32700, "Parse error", 400);
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0") {
    return rpcError(null, -32600, "Invalid Request", 400);
  }
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};
  const meta = params._meta && typeof params._meta === "object" ? params._meta : {};
  const metaVersion = meta[`${M}protocolVersion`];
  const modern = metaVersion !== undefined || pv === MODERN;
  const isRequest = "id" in msg && typeof msg.method === "string";

  if (modern) {
    // 新版：版本、方法、工具名稱都要在 header 和內文各寫一次，而且要一致
    const mismatch = (why: string) => rpcError(msg.id, -32020, `Header mismatch: ${why}`, 400);
    if (typeof metaVersion !== "string") return mismatch(`_meta "${M}protocolVersion" is required`);
    if (pv !== metaVersion) return mismatch(`MCP-Protocol-Version header '${pv ?? ""}' does not match body value '${metaVersion}'`);
    if (metaVersion !== MODERN) return rpcError(msg.id, -32022, "Unsupported protocol version", 400, { supported: SUPPORTED, requested: metaVersion });
    if (!isRequest) return new Response(null, { status: 202 });
    if (req.headers.get("mcp-method") !== msg.method) return mismatch(`Mcp-Method header does not match method '${msg.method}'`);
    if (msg.method === "tools/call" && decodeHeader(req.headers.get("mcp-name")) !== params.name) return mismatch("Mcp-Name header does not match params.name");
  } else if (pv && !LEGACY_VERSIONS.includes(pv)) {
    return rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${pv}. Supported: ${SUPPORTED.join(", ")}`, 400);
  }

  if (!isRequest) {
    // 舊版的通知或回應：收下即可
    if (typeof msg.method === "string" || "result" in msg || "error" in msg) return new Response(null, { status: 202 });
    return rpcError(null, -32600, "Invalid Request", 400);
  }
  if (msg.id === null || (typeof msg.id !== "string" && typeof msg.id !== "number")) {
    return rpcError(null, -32600, "id must be a string or number", 400);
  }
  ctx.waitUntil(touchConnection(env, conn, clientIp(req)));
  const reply = (result: Record<string, unknown>) =>
    jsonRes({ jsonrpc: "2.0", id: msg.id, result: modern ? { resultType: "complete", ...result, _meta: { [`${M}serverInfo`]: SERVER_INFO } } : result });
  const toolError = (text: string) => reply({ content: [{ type: "text", text }], isError: true });

  switch (msg.method) {
    case "server/discover":
      return reply({ supportedVersions: SUPPORTED, capabilities: CAPABILITIES, instructions: INSTRUCTIONS, ...(!modern && { serverInfo: SERVER_INFO }), ttlMs: 3600000, cacheScope: "private" });
    case "initialize":
      if (modern) break;
      return reply({
        protocolVersion: LEGACY_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : LEGACY_VERSIONS[0],
        capabilities: CAPABILITIES,
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    case "ping":
      if (modern) break;
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS, ...(modern && { ttlMs: 3600000, cacheScope: "private" }) });
    case "tools/call": {
      const name = params.name;
      const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
      if (!TOOLS.some((t) => t.name === name)) return rpcError(msg.id, -32602, `Unknown tool: ${name}`);
      try {
        if (name === "list_2fa_accounts") {
          const accounts = (await connectionAccounts(env, conn)).map(publicAccount(conn));
          return reply({ content: [{ type: "text", text: JSON.stringify({ accounts }) }], structuredContent: { accounts } });
        }
        if (typeof args.query !== "string" || !args.query.trim()) return toolError("query must be a non-empty string");
        const r = await getCode(env, ctx, conn, req, args.query, issueOptions(args));
        if (r.status === "denied") return toolError(r.message);
        const body = codeBody(r);
        // 等待審核不是錯誤：AI 只要照 retry_after_seconds 再叫一次
        const text = r.status === "ok" ? JSON.stringify(body) : `${r.message} ${JSON.stringify(body)}`;
        return reply({ content: [{ type: "text", text }], structuredContent: body });
      } catch (e) {
        if (e instanceof HttpError) return toolError(e.message);
        throw e;
      }
    }
  }
  return rpcError(msg.id, -32601, `Method not found: ${msg.method}`, modern ? 404 : 200);
}
