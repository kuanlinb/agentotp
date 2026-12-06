// AgentOTP 入口：安全標頭 → 限流 → REST(abx token) / MCP(OAuth 或 abx token) / 網頁 App
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import type { Env } from "./env";
import { HttpError, clientIp, now, randomId } from "./lib/util";
import { secretConfigured } from "./lib/keys";
import { dailyCounter, ipKey, loadActiveConnection, rateLimit } from "./lib/core";
import { bearer, verifyApiToken, TOKEN_RE } from "./lib/tokens";
import { handleMcp, handleRest, jsonRes } from "./routes/agent";
import { auth } from "./routes/auth";
import { app as appApi } from "./routes/app";
import { csrf, type AppEnv } from "./routes/session";
import { testRoutes } from "./routes/test";
import { setup } from "./routes/setup";
import { withConfig, wrongHost } from "./lib/config";
import { APP_VERSION } from "../shared/brand";
import { consentCookie, consentTtl, sealConsent } from "./lib/consent";

// ---------- 網頁 App 與授權頁（OAuthProvider 的 defaultHandler）----------

const web = new Hono<AppEnv>();

web.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.code, message: err.message, ...(err.params && { params: err.params }) }, err.status as 400);
  const rid = randomId(10);
  console.error("unhandled", rid, err.stack || err.message);
  return c.json({ error: "internal", message: `Server error (code ${rid})` }, 500);
});

web.use("/auth/*", csrf);
web.use("/app-api/*", csrf);
web.route("/auth/setup", setup);
web.route("/auth", auth);
web.route("/app-api", appApi);
web.route("/test", testRoutes);

// OAuth 授權：解析要求、存起來，再導到網頁 App 的同意頁
web.get("/authorize", async (c) => {
  let authRequest;
  try {
    authRequest = await c.env.OAUTH_PROVIDER.parseAuthRequest(c.req.raw);
  } catch (e) {
    return c.text(`Invalid authorization request: ${(e as Error).message}`, 400);
  }
  const d = await c.env.OAUTH_PROVIDER.describeConsent(authRequest);
  // 只留同意頁要顯示的欄位，cookie 才不會太大
  const consent = { clientId: d.clientId, clientName: d.clientName.slice(0, 100), clientDomain: d.clientDomain, redirectHost: d.redirectHost, redirectIsLoopback: d.redirectIsLoopback };
  const id = randomId(24);
  const sealed = await sealConsent(c.env, id, { authRequest, consent });
  if (sealed.length > 3800) return c.text("Authorization request too large", 400);
  c.header("set-cookie", `${consentCookie(id)}=${sealed}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${consentTtl}`);
  // 舊的同意 cookie 清掉，只留最新這一個：一直開 /authorize 不會讓 cookie 越積越多、撐爆請求標頭
  const old = [...(c.req.header("cookie") || "").matchAll(/(?:^|;\s*)(__Host-abx_oauth_[a-z2-7]+)=/g)].map((m) => m[1]);
  for (const name of old) c.header("set-cookie", `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`, { append: true });
  return c.redirect(`/connect/${id}`, 302);
});

web.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

// ---------- MCP（OAuth 或 abx token）----------

const REVOKED_MSG = "This connection was revoked by the owner, has expired, or the token is invalid. Do not retry with the same token; tell the user and ask them to reconnect in AgentOTP (AI connections).";

const mcpHandler = {
  async fetch(req: Request, env: Env, ctx: ExecutionContext & { props?: { connectionId?: string } }) {
    const conn = ctx.props?.connectionId ? await loadActiveConnection(env, ctx.props.connectionId) : null;
    if (!conn) {
      return jsonRes({ error: "invalid_token", error_description: REVOKED_MSG }, 401, {
        "www-authenticate": `Bearer error="invalid_token", resource_metadata="${env.ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
      });
    }
    try {
      return await handleMcp(req, env, ctx, conn);
    } catch (e) {
      return errorResponse(e);
    }
  },
};

function makeProvider(env: Env) {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: mcpHandler as any,
    defaultHandler: web as any,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: ["mcp"],
    accessTokenTTL: 86400, // 撤銷靠每次請求查 D1，所以拉長不影響即時撤銷，又省 KV 寫入
    refreshTokenTTL: 90 * 86400,
    refreshTokenIdleTTL: 30 * 86400,
    // 新版 MCP 用戶端用網址當 client_id（CIMD），不必再動態註冊
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: { resource: `${env.ORIGIN}/mcp`, resource_name: "AgentOTP 2FA", scopes_supported: ["mcp"] },
    // 自己發的 abx_ API token 也能用在 /mcp
    resolveExternalToken: async ({ token, env }) => {
      if (!TOKEN_RE.test(token)) return null;
      const conn = await verifyApiToken(env, token);
      return conn ? { props: { connectionId: conn.id }, audience: `${env.ORIGIN}/mcp` } : null;
    },
  });
}

/** 動態註冊的全站每日上限：預設 100（免費方案 KV 每天只能寫 1000 次），0 = 關閉 */
function dcrDailyLimit(env: Env): number {
  const raw = env.DCR_DAILY_LIMIT?.trim();
  const n = raw ? Number(raw) : 100;
  return Number.isInteger(n) && n >= 0 ? n : 100;
}

// 設定跟著 ORIGIN 走，所以依 ORIGIN 快取
const providers = new Map<string, OAuthProvider<Env>>();
const getProvider = (env: Env) => {
  let p = providers.get(env.ORIGIN);
  if (!p) providers.set(env.ORIGIN, (p = makeProvider(env)));
  return p;
};

function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return jsonRes({ error: e.code, message: e.message }, e.status);
  const rid = randomId(10);
  console.error("unhandled", rid, (e as Error)?.stack || e);
  return jsonRes({ error: "internal", message: `Server error (code ${rid})` }, 500);
}

const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'", "worker-src 'self' blob:", "manifest-src 'self'",
  "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'self'",
].join("; ");

function withSecurityHeaders(res: Response, path: string): Response {
  // 101/轉址等特殊回應不動
  if (res.status === 101) return res;
  const r = new Response(res.body, res);
  const h = r.headers;
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "no-referrer");
  h.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  h.set("cross-origin-opener-policy", "same-origin");
  h.set("permissions-policy", "camera=(self), microphone=(), geolocation=()");
  if ((h.get("content-type") || "").includes("text/html")) {
    h.set("content-security-policy", CSP);
    h.set("cache-control", "no-cache");
  }
  if (/^\/(api|app-api|auth|mcp|oauth|authorize|test)/.test(path)) h.set("cache-control", "no-store");
  if (path === "/sw.js") h.set("cache-control", "no-cache");
  return r;
}

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const path = new URL(req.url).pathname;

  // 健康檢查：給監控用，不寫 D1。schema 落後代表程式比資料庫新，要先跑 migration
  if (path === "/healthz") {
    await rateLimit(env, env.IP_RL, `health:${ipKey(clientIp(req))}`, 30);
    // 讀最新 migration 加的欄位：忘了套用 migration 就會回報 behind
    const schema = await env.DB.prepare(`SELECT (SELECT cred_id FROM sessions LIMIT 1) AS a, (SELECT accepted_at FROM shares LIMIT 1) AS b`)
      .first().then(() => "ok", () => "behind");
    return jsonRes({ ok: schema === "ok", version: APP_VERSION, schema }, schema === "ok" ? 200 : 503);
  }

  // 沒設根金鑰：登入簽章和同意 cookie 的金鑰會變成任何人都算得出來的常數，所以除了健康檢查、
  // 首次設定頁（告訴你要先設金鑰）和靜態網頁以外，一律拒絕服務
  if (!secretConfigured(env) && /^\/(api|app-api|auth|mcp|oauth|authorize|test|\.well-known\/oauth)/.test(path) && !path.startsWith("/auth/setup")) {
    return jsonRes({ error: "no_root_secret", message: "AGENTOTP_SECRET is not configured. Run `npx wrangler secret put AGENTOTP_SECRET`, then reload." }, 503);
  }

  // 給程式用的 REST：只收 abx_ token
  if (path.startsWith("/api/v1/")) {
    await rateLimit(env, env.IP_RL, `api:${ipKey(clientIp(req))}`, 120);
    const token = bearer(req);
    const conn = TOKEN_RE.test(token) ? await verifyApiToken(env, token) : null;
    if (!conn) {
      await rateLimit(env, env.IP_RL, `badtoken:${ipKey(clientIp(req))}`, 30, true);
      return jsonRes({ error: "invalid_token", message: "This token is missing, invalid, or was revoked by the owner. Do not retry. Ask the user to create a new connection in AgentOTP (AI connections)." }, 401);
    }
    return handleRest(req, env, ctx, conn);
  }

  // MCP：瀏覽器跨站請求一律拒絕（防 DNS rebinding）；依 IP 限流
  if (path === "/mcp" || path.startsWith("/mcp/")) {
    const origin = req.headers.get("origin");
    if (origin && origin !== env.ORIGIN) return jsonRes({ error: "forbidden_origin" }, 403);
    await rateLimit(env, env.IP_RL, `mcp:${ipKey(clientIp(req))}`, 120);
  }

  // OAuth 公開端點：依 IP 限流；動態註冊另有全站每日上限（免費方案 KV 每天只能寫 1000 次）
  if (path === "/authorize" || path.startsWith("/oauth/")) {
    await rateLimit(env, env.IP_RL, `oauth:${ipKey(clientIp(req))}`, 30);
    if (path === "/oauth/register" && req.method === "POST") {
      // 每個 IP 每天 5 個、全站每天 100 個新連接器（KV 寫入額度有限）；先擋 IP，避免單一來源吃光全站額度
      // IPv6 以 /48 計（一般用戶拿得到整段 /48，用 /64 計等於每人有上萬個額度）
      // 全站每日上限可以用 DCR_DAILY_LIMIT 調整；設成 0 就關掉動態註冊，只接受網址型 client_id（CIMD）和 abx_ token
      const globalLimit = dcrDailyLimit(env);
      if (globalLimit === 0) {
        return jsonRes({ error: "access_denied", error_description: "Dynamic client registration is turned off on this server. Use a client that supports a URL as client_id (CIMD), or an abx_ token from AgentOTP > AI connections." }, 403);
      }
      if (!(await dailyCounter(env, `dcr:${ipKey(clientIp(req), 3)}`, 5)) || !(await dailyCounter(env, "dcr", globalLimit))) {
        return jsonRes({
          error: "temporarily_unavailable",
          error_description: "Daily limit for new connector registrations reached; try again tomorrow. Clients that use a URL as client_id (CIMD) " +
            "do not need to register, and any client can use an abx_ token from AgentOTP > AI connections instead.",
        }, 429);
      }
    }
  }

  const res = await getProvider(env).fetch(req, env, ctx);
  // MCP 的 401：不管是 abx_ token 或 OAuth token，都講清楚是被撤銷或失效、不要重試
  if (res.status === 401 && (path === "/mcp" || path.startsWith("/mcp/")) && req.headers.get("authorization")) {
    // 和 /api/v1 一樣：錯的 token 記在 D1，不只記在單一 isolate 的記憶體
    await rateLimit(env, env.IP_RL, `badtoken:${ipKey(clientIp(req))}`, 30, true);
    const h = new Headers(res.headers);
    h.set("content-type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ error: "invalid_token", error_description: REVOKED_MSG }), { status: 401, headers: h });
  }
  return res;
}

export default {
  async fetch(req: Request, rawEnv: Env, ctx: ExecutionContext): Promise<Response> {
    const path = new URL(req.url).pathname;
    let res: Response;
    try {
      const env = await withConfig(rawEnv, req);
      res = wrongHost(env, req) ?? (await route(req, env, ctx));
    } catch (e) {
      res = errorResponse(e);
    }
    return withSecurityHeaders(res, path);
  },

  // 每天清理：過期 challenge / session / 計數、180 天前的紀錄、過期的審核
  async scheduled(_: ScheduledController, env: Env) {
    const t = now();
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM challenges WHERE expires_at < ?`).bind(t),
      env.DB.prepare(`DELETE FROM sessions WHERE expires_at < ? OR revoked_at < ?`).bind(t, t - 7 * 86400),
      // 每日計數（window = 天）和每分鐘計數（window = 分鐘，數字大很多）分開清
      env.DB.prepare(`DELETE FROM counters WHERE window < ? OR (window > 1000000 AND window < ?)`).bind(Math.floor(t / 86400) - 2, Math.floor(t / 60) - 10),
      env.DB.prepare(`DELETE FROM audit_log WHERE ts < ?`).bind(t - 180 * 86400),
      env.DB.prepare(`UPDATE approvals SET status = 'expired' WHERE status IN ('pending', 'approved') AND expires_at < ?`).bind(t),
      env.DB.prepare(`DELETE FROM approvals WHERE created_at < ?`).bind(t - 30 * 86400),
      env.DB.prepare(`DELETE FROM invites WHERE (used_at IS NOT NULL OR expires_at < ?) AND created_at < ?`).bind(t, t - 30 * 86400),
      env.DB.prepare(`DELETE FROM connections WHERE revoked_at IS NOT NULL AND revoked_at < ?`).bind(t - 90 * 86400),
    ]);
  },
};
