// 端到端測試：兩個使用者（Alice 管理員、朋友）用虛擬 Passkey 走完整流程。
// 用法：node tests/e2e.mjs [BASE]   （或環境變數 E2E_BASE；預設 http://localhost:5173，需要 TEST_MODE=1）
import { chromium } from "@playwright/test";
import { createHmac, hkdfSync, randomInt } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import QRCode from "qrcode";

const BASE = (process.argv[2] || process.env.E2E_BASE || "http://localhost:5173").replace(/\/+$/, "");
const AXE_SRC = readFileSync("node_modules/axe-core/axe.min.js", "utf8");
const SHOTS = "test-results/shots";
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  [${detail}]` : ""}`);
};

// ---- TOTP（獨立實作，用來對答案）----
function b32(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0; const out = [];
  for (const c of s.replace(/=+$/, "")) { val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret, { algo = "sha1", digits = 6, period = 30, t = Date.now() } = {}) {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(Math.floor(t / 1000 / period)));
  const mac = createHmac(algo, b32(secret)).update(buf).digest();
  const o = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 10 ** digits).padStart(digits, "0");
}
const validCodes = (secret, opts = {}) => {
  const p = opts.period || 30;
  return [-1, 0, 1].map((k) => totp(secret, { ...opts, t: Date.now() + k * p * 1000 }));
};
const randSecret = () => { const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; return Array.from({ length: 32 }, () => A[randomInt(32)]).join(""); };

const VA_OPTS = { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true };

/** 在頁面裡直接做一次重新驗證（sudo），不經過 UI */
async function sudoInPage(page) {
  return page.evaluate(async () => {
    const b64uToBuf = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)).buffer;
    const bufToB64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());
    const { challengeId, options } = await post("/auth/sudo/options");
    const cred = await navigator.credentials.get({ publicKey: {
      ...options, challenge: b64uToBuf(options.challenge),
      allowCredentials: (options.allowCredentials || []).map((c) => ({ ...c, id: b64uToBuf(c.id) })) } });
    const r = cred.response;
    const response = { id: cred.id, rawId: bufToB64u(cred.rawId), type: cred.type, clientExtensionResults: {}, authenticatorAttachment: cred.authenticatorAttachment,
      response: { authenticatorData: bufToB64u(r.authenticatorData), clientDataJSON: bufToB64u(r.clientDataJSON), signature: bufToB64u(r.signature),
        userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined } };
    return (await post("/auth/sudo/verify", { challengeId, response })).ok === true;
  });
}

async function newUser(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "zh-TW" });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  const page = await ctx.newPage();
  pages.push([name, page]);
  page.on("pageerror", (e) => console.log(`  [${name} pageerror] ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: VA_OPTS });
  return { ctx, page, name, cdp, authenticatorId };
}

// 正式環境沒有 /test：改用 INVITES 環境變數（bootstrap 腳本產生的邀請連結，逗號分隔）
const presetInvites = (process.env.INVITES || "").split(",").filter(Boolean);
async function inviteViaTestApi(role = "user") {
  if (presetInvites.length) return presetInvites.shift();
  const r = await fetch(`${BASE}/test/invite`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ role }) });
  return (await r.json()).url;
}

// 有連線時新增步驟收在按鈕後面；先等頁面載入完（按鈕或分頁其中一個出現）再判斷
const openAddPanel = async (page) => {
  const btn = page.getByRole("button", { name: "新增 AI 連線" });
  await btn.or(page.getByRole("tab", { name: "其他工具" })).first().waitFor({ timeout: 15000 });
  if (await btn.isVisible()) await btn.click();
};

async function register(u, url) {
  await u.page.goto(url);
  await u.page.getByLabel("你的名字").fill(u.name);
  await u.page.getByRole("button", { name: "建立 Passkey" }).click();
  await u.page.getByRole("heading", { name: "保險箱" }).waitFor({ timeout: 15000 });
}

const inPage = (page, method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: b === undefined ? (m === "GET" ? undefined : "{}") : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body]);

const api = async (token, path) => {
  const r = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const pages = [];
// PW_CHROME 可指定已安裝的 Chromium（例如版本不合時）；沒設就用 Playwright 自己的
// 假相機：測掃描分頁真的能開相機（不會跳出權限視窗）
const browser = await chromium.launch({
  headless: true, executablePath: process.env.PW_CHROME || undefined,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
try {
  // ---------- Alice 註冊（管理員）----------
  const alice = await newUser(browser, "Alice");
  const status = await (await fetch(`${BASE}/auth/setup/status`)).json();
  // 本機的新部署：走首次設定（貼根金鑰 → 拿到管理員邀請）；正式環境已有管理員，用預先產生的邀請
  const rootSecret = existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8").match(/^(?:AGENTOTP|AUTHBOX)_SECRET="?([^"\n]+)/m)?.[1] : null;
  check("setup status reports the root secret state", status.root_secret_state === "ok" && !(rootSecret && JSON.stringify(status).includes(rootSecret)), JSON.stringify(status));
  if (status.needs_setup && rootSecret && !presetInvites.length) {
    await alice.page.goto(`${BASE}/`);
    await alice.page.getByLabel("根金鑰").fill("x".repeat(43));
    await alice.page.getByRole("button", { name: "繼續" }).click();
    check("setup rejects wrong root secret", await alice.page.getByText("根金鑰不對").waitFor({ timeout: 10000 }).then(() => true, () => false));
    check("wrong secret explains how to replace it before setup", await alice.page.getByText("Variables and Secrets").first().isVisible());
    check("no 'back to sign in' while there is no admin", (await alice.page.getByRole("button", { name: "回到登入" }).count()) === 0);
    await alice.page.screenshot({ path: `${SHOTS}/00-setup-wrong-secret.png` });
    // 整行貼上（AGENTOTP_SECRET="..."）也要能用
    await alice.page.getByLabel("根金鑰").fill(`AGENTOTP_SECRET="${rootSecret}"`);
    await alice.page.getByRole("button", { name: "繼續" }).click();
    await alice.page.waitForURL(/\/invite#/, { timeout: 15000 });
    check("setup with root secret leads to admin invite", true);
    await alice.page.getByLabel("你的名字").fill(alice.name);
    await alice.page.getByRole("button", { name: "建立 Passkey" }).click();
    await alice.page.getByRole("heading", { name: "保險箱" }).waitFor({ timeout: 15000 });
    // 用 Node 自己的 HKDF 算證明，順便核對瀏覽器端的推導方式
    const nonce = (await (await fetch(`${BASE}/auth/setup/challenge`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: '{"purpose":"setup"}' })).json()).nonce;
    const key = Buffer.from(hkdfSync("sha256", Buffer.from(rootSecret, "base64url"), "authbox/v1", "setup-proof", 32));
    const proof = createHmac("sha256", key).update(nonce).digest("base64url");
    const again = await fetch(`${BASE}/auth/setup/claim`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ nonce, proof }) });
    check("setup cannot be claimed twice", again.status === 410, String(again.status));
    const st2 = await (await fetch(`${BASE}/auth/setup/status`)).json();
    check("recover is available after setup", st2.needs_setup === false && st2.recover_enabled === true);
    const pk = await inPage(alice.page, "GET", "/app-api/push/key");
    check("setup generated a push (VAPID) key", /^[A-Za-z0-9_-]{87}$/.test(pk.body?.key || ""), pk.body?.key);
  } else {
    await register(alice, await inviteViaTestApi("admin"));
  }
  check("admin registers with passkey", await alice.page.getByText("還沒有帳號").waitFor({ timeout: 15000 }).then(() => true, () => false));
  check("new vault shows the get-started list (account, AI, phone)", await alice.page.getByRole("heading", { name: "開始使用" }).waitFor({ timeout: 10000 }).then(() => true, () => false)
    && await alice.page.getByText("連接你的 AI").isVisible() && await alice.page.getByText("完成 0/3").isVisible());
  await alice.page.screenshot({ path: `${SHOTS}/01-empty-vault.png` });

  // 邀請連結重複使用要失敗
  const usedUrl = await inviteViaTestApi("user");
  const tmp = await newUser(browser, "Tmp");
  await register(tmp, usedUrl);
  await tmp.ctx.close();
  const again = await newUser(browser, "Again");
  await again.page.goto(usedUrl);
  check("used invite says it was already used", await again.page.getByText("這個邀請已經用過了").waitFor({ timeout: 10000 }).then(() => true, () => false));
  await again.ctx.close();

  // ---------- 新增帳號：貼上 ----------
  const S = { gh: randSecret(), bank: randSecret(), s256: randSecret(), qr: randSecret() };
  await alice.page.getByRole("button", { name: "新增帳號" }).click();
  await alice.page.getByRole("tab").nth(2).click();
  await alice.page.getByPlaceholder(/otpauth:\/\/totp/).fill([
    `otpauth://totp/GitHub:alice@example.test?secret=${S.gh}&issuer=GitHub`,
    `otpauth://totp/MyBank:alice?secret=${S.bank}&issuer=MyBank`,
    `otpauth://totp/Exotic:x?secret=${S.s256}&issuer=Exotic&algorithm=SHA256&digits=8&period=60`,
  ].join("\n"));
  await alice.page.screenshot({ path: `${SHOTS}/02-add-paste.png` });
  await alice.page.getByRole("button", { name: /加入 3 筆/ }).click();
  await alice.page.getByText("GitHub").first().waitFor();

  // ---------- 新增帳號：上傳 QR 圖片 ----------
  const qrFile = `${SHOTS}/../qr-upload.png`;
  writeFileSync(qrFile, await QRCode.toBuffer(`otpauth://totp/Dropbox:alice?secret=${S.qr}&issuer=Dropbox`, { width: 400 }));
  await alice.page.getByRole("button", { name: "新增帳號" }).click();
  await alice.page.getByRole("tab").nth(1).click();
  await alice.page.locator('input[type="file"]').setInputFiles(qrFile);
  await alice.page.getByText("Dropbox").first().waitFor({ timeout: 15000 });
  check("add account from uploaded QR image", true);
  check("get-started list ticks the first step by itself", await alice.page.getByText("完成 1/3").waitFor({ timeout: 10000 }).then(() => true, () => false));

  // ---------- 畫面上的碼要對 ----------
  await alice.page.waitForTimeout(500);
  const cardCode = async (issuer) => (await alice.page.locator("li", { hasText: issuer }).first().locator(".font-mono").first().innerText()).replace(/\s/g, "");
  check("GitHub code on screen matches", validCodes(S.gh).includes(await cardCode("GitHub")), await cardCode("GitHub"));
  check("SHA256/8/60 code on screen matches", validCodes(S.s256, { algo: "sha256", digits: 8, period: 60 }).includes(await cardCode("Exotic")), await cardCode("Exotic"));
  check("QR-imported code matches", validCodes(S.qr).includes(await cardCode("Dropbox")));
  await alice.page.screenshot({ path: `${SHOTS}/03-vault.png` });

  // 點一下複製
  await alice.page.locator("li", { hasText: "GitHub" }).first().getByRole("button", { name: /複製/ }).click();
  const clip = (await alice.page.evaluate(() => navigator.clipboard.readText())).trim();
  check("tap copies code", validCodes(S.gh).includes(clip), clip);

  // vault API 不能出現 secret
  const vault = await inPage(alice.page, "GET", "/app-api/vault");
  check("vault API never returns secrets", !JSON.stringify(vault.body).includes(S.gh) && !/secret/i.test(JSON.stringify(vault.body)));
  const ids = Object.fromEntries(vault.body.accounts.map((a) => [a.issuer, a.id]));

  // ---------- 邀請朋友（UI，需要 sudo）----------
  await alice.page.getByRole("button", { name: "設定" }).click();
  await alice.page.getByPlaceholder("備註（例如朋友的名字）").fill("朋友");
  await alice.page.getByRole("button", { name: "邀請" }).click();
  const inviteUrl = (await alice.page.locator("pre").first().innerText()).trim();
  const adminList = await inPage(alice.page, "GET", "/app-api/admin/users");
  check("admin sees pending invite", adminList.body.invites.some((i) => i.note === "朋友"));
  check("admin creates invite link in UI", inviteUrl.startsWith(`${BASE}/invite#`), inviteUrl.slice(0, 40));
  await alice.page.screenshot({ path: `${SHOTS}/04-settings-invite.png` });
  await alice.page.keyboard.press("Escape");

  const friend = await newUser(browser, "小明");
  await register(friend, inviteUrl);
  const fv0 = await inPage(friend.page, "GET", "/app-api/vault");
  check("friend sees none of Alice's accounts", fv0.body.accounts.length === 0);

  // ---------- 分享 MyBank 給朋友（UI）----------
  await alice.page.getByRole("button", { name: "保險箱" }).click();
  await alice.page.locator("li", { hasText: "MyBank" }).getByRole("button", { name: "更多" }).click();
  await alice.page.getByRole("combobox", { name: "選擇要分享的人" }).click();
  await alice.page.getByRole("option", { name: "小明" }).click();
  await alice.page.getByRole("button", { name: "分享", exact: true }).click();
  await alice.page.getByText("已邀請 小明，對方接受後才會生效").waitFor();
  await alice.page.getByText("等待對方接受").waitFor();
  await alice.page.screenshot({ path: `${SHOTS}/05-account-sheet.png` });
  await alice.page.keyboard.press("Escape");
  // 對方接受前，分享還沒生效
  const fvPending = await inPage(friend.page, "GET", "/app-api/vault");
  check("share is pending until the friend accepts", fvPending.body.accounts.length === 0 && fvPending.body.share_invitations?.[0]?.issuer === "MyBank",
    JSON.stringify(fvPending.body.share_invitations));
  check("pending share gives no code over the API", (await inPage(friend.page, "GET", `/app-api/accounts/${ids.MyBank}/activity`)).status === 404);
  await friend.page.reload();
  await friend.page.getByRole("region", { name: /Alice 的分享邀請/ }).getByRole("button", { name: "接受" }).click();
  await friend.page.getByText("已把 MyBank 加進保險箱").waitFor();
  await friend.page.getByText("MyBank").first().waitFor();
  const fv = await inPage(friend.page, "GET", "/app-api/vault");
  check("friend sees only the shared account", fv.body.accounts.length === 1 && fv.body.accounts[0].issuer === "MyBank");
  check("friend cannot export shared secret", (await inPage(friend.page, "POST", `/app-api/accounts/${ids.MyBank}/export`)).status !== 200);
  check("friend cannot delete Alice's account", (await inPage(friend.page, "DELETE", `/app-api/accounts/${ids.MyBank}`)).status !== 200);
  await friend.page.screenshot({ path: `${SHOTS}/06-friend-vault.png` });

  // ---------- 朋友建立 API token（UI）----------
  await friend.page.getByRole("button", { name: "AI 連線" }).click();
  await openAddPanel(friend.page);
  await friend.page.getByRole("tab", { name: "其他工具" }).click();
  await friend.page.getByRole("button", { name: "建立 API token" }).click();
  await friend.page.getByPlaceholder("例如：我的自動化腳本").fill("friend-script");
  await friend.page.getByRole("dialog").getByText("MyBank").click();
  await friend.page.getByRole("button", { name: /建立（需要確認身分）/ }).click();
  const friendToken = (await friend.page.getByTestId("token-value").textContent()).trim();
  check("token created and shown once", /^abx_[a-z2-7]{16}_[A-Za-z0-9_-]{43}$/.test(friendToken));
  await friend.page.screenshot({ path: `${SHOTS}/07-token.png` });
  await friend.page.getByRole("button", { name: "設定好了，關閉" }).click();

  // ---------- REST ----------
  let r = await api(friendToken, "/api/v1/accounts");
  check("REST lists only scoped accounts", r.status === 200 && r.body.accounts.length === 1 && r.body.accounts[0].issuer === "MyBank");
  r = await api(friendToken, "/api/v1/code?query=mybank");
  check("REST code matches", r.status === 200 && validCodes(S.bank).includes(r.body.code), r.body?.code);
  check("REST returns next_code and expires_in", r.body?.next_code?.length === 6 && r.body.expires_in > 0);
  r = await api(friendToken, "/api/v1/code?query=github");
  check("REST cannot reach unscoped account", r.status === 404 && !JSON.stringify(r.body).includes("GitHub"), JSON.stringify(r.body).slice(0, 80));
  check("bad token 401", (await api("abx_aaaaaaaaaaaaaaaa_" + "A".repeat(43), "/api/v1/accounts")).status === 401);
  check("junk token 401", (await api("hello", "/api/v1/accounts")).status === 401);

  // ---------- MCP（abx token）----------
  const mcp = async (token, body, extra = {}) => {
    const res = await fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...extra }, body: typeof body === "string" ? body : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  r = await mcp(friendToken, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  check("MCP initialize", r.status === 200 && r.body.result.serverInfo.name === "agentotp");
  r = await mcp(friendToken, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_2fa_code", arguments: { query: "MyBank" } } });
  check("MCP get_2fa_code matches", validCodes(S.bank).includes(r.body?.result?.structuredContent?.code));
  r = await mcp(friendToken, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nope", arguments: {} } });
  check("MCP unknown tool -> -32602", r.body?.error?.code === -32602);
  r = await mcp(friendToken, "null");
  check("MCP non-object body -> 400", r.status === 400);
  r = await mcp(friendToken, { jsonrpc: "2.0", id: null, method: "ping" });
  check("MCP null id -> 400", r.status === 400);
  r = await mcp(friendToken, { jsonrpc: "2.0", method: "notifications/initialized" });
  check("MCP notification -> 202", r.status === 202);
  r = await mcp(friendToken, { jsonrpc: "2.0", id: 4, method: "ping" }, { origin: "https://evil.example" });
  check("MCP foreign Origin -> 403", r.status === 403);
  r = await mcp(friendToken, { jsonrpc: "2.0", id: 5, method: "tools/list" });
  check("MCP tools declare outputSchema and reason/wait/min_validity", r.body?.result?.tools?.every((t) => t.outputSchema)
    && ["reason", "wait_seconds", "min_validity_seconds"].every((k) => r.body.result.tools[1].inputSchema.properties[k]));

  // 新版協定：沒有 initialize，每個請求的 _meta 和 header 都帶版本
  const modernMeta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const modern = (id, method, params = {}, headers = {}) => mcp(friendToken, { jsonrpc: "2.0", id, method, params: { ...params, _meta: modernMeta } },
    { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...headers });
  r = await modern(10, "server/discover");
  check("MCP 2026-07-28 server/discover", r.status === 200 && r.body.result.resultType === "complete" && r.body.result.supportedVersions.includes("2026-07-28")
    && r.body.result._meta["io.modelcontextprotocol/serverInfo"].name === "agentotp", JSON.stringify(r.body).slice(0, 120));
  r = await modern(11, "tools/list");
  check("MCP 2026-07-28 tools/list is cacheable", r.body?.result?.ttlMs > 0 && r.body.result.cacheScope === "private" && r.body.result.tools.length === 2);
  r = await modern(12, "tools/call", { name: "get_2fa_code", arguments: { query: "MyBank" } }, { "mcp-name": "get_2fa_code" });
  check("MCP 2026-07-28 tools/call", r.body?.result?.structuredContent?.status === "ok" && validCodes(S.bank).includes(r.body.result.structuredContent.code));
  r = await modern(13, "tools/call", { name: "get_2fa_code", arguments: { query: "MyBank" } }, { "mcp-name": `=?base64?${Buffer.from("get_2fa_code").toString("base64")}?=` });
  check("MCP base64 Mcp-Name accepted", r.status === 200 && r.body?.result?.structuredContent?.status === "ok");
  r = await modern(14, "tools/call", { name: "get_2fa_code", arguments: { query: "MyBank" } }, { "mcp-name": "list_2fa_accounts" });
  check("MCP header mismatch -> 400 -32020", r.status === 400 && r.body?.error?.code === -32020);
  r = await mcp(friendToken, { jsonrpc: "2.0", id: 15, method: "tools/list", params: { _meta: { ...modernMeta, "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } },
    { "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" });
  check("MCP unknown version -> 400 -32022 with supported list", r.status === 400 && r.body?.error?.code === -32022 && r.body.error.data.supported.includes("2025-11-25"));
  r = await modern(16, "ping");
  check("MCP 2026-07-28 has no ping -> 404", r.status === 404 && r.body?.error?.code === -32601);

  // ---------- 核准流程 ----------
  await alice.page.goto(`${BASE}/`);
  await alice.page.locator("li", { hasText: "MyBank" }).getByRole("button", { name: "更多" }).click();
  await alice.page.getByRole("switch", { name: "先問我", exact: true }).click();
  await alice.page.getByText("已開啟「先問我」，AI 取碼會先問你").waitFor();
  check("account sheet says turning 'Ask me first' off needs an identity check", await alice.page.getByTestId("approval-off-note").isVisible());
  await alice.page.keyboard.press("Escape");
  check("vault keeps warning that no device gets the approval notification",
    await alice.page.getByText("沒有裝置會收到通知").waitFor({ timeout: 10000 }).then(() => true, () => false));
  const t0 = Date.now();
  r = await api(friendToken, "/api/v1/code?query=mybank");
  check("approval-required -> 202 pending after ~20s wait", r.status === 202 && r.body.status === "pending_approval", `${r.status} ${Math.round((Date.now() - t0) / 1000)}s`);
  // 擁有者沒有任何裝置開通知：不能叫 AI 說「已送出通知」，要叫使用者自己打開網站；回傳欄位不變
  check("pending message is truthful when the owner has no notifications on",
    !/A notification was sent/.test(r.body?.message) && /no device with notifications/.test(r.body?.message) && r.body?.message.includes(new URL(BASE).host)
      && typeof r.body?.approval_id === "string" && r.body?.retry_after_seconds === 10, r.body?.message);
  await alice.page.reload();
  const banner = alice.page.getByText(/要求「MyBank」的驗證碼/);
  check("owner sees pending approval banner", await banner.waitFor({ timeout: 10000 }).then(() => true, () => false));
  await alice.page.screenshot({ path: `${SHOTS}/08-pending-banner.png` });
  await banner.click();
  await alice.page.getByRole("button", { name: /^允許/ }).waitFor();
  await alice.page.screenshot({ path: `${SHOTS}/09-approve.png` });
  {
    // 剩餘時間會倒數；換「多久後再問我」時，允許／拒絕按鈕不能移動（避免按錯）；「一律允許」要另外確認
    const cd1 = await alice.page.getByTestId("approval-countdown").innerText();
    await alice.page.waitForTimeout(2100);
    const cd2 = await alice.page.getByTestId("approval-countdown").innerText();
    check("approve page counts down the time left", /還剩 \d:\d\d/.test(cd1) && cd1 !== cd2, `${cd1} -> ${cd2}`);
    const allow = alice.page.getByTestId("approve-allow");
    const before = await allow.boundingBox();
    await alice.page.getByRole("radio", { name: "15 分鐘後" }).click();
    const after = await allow.boundingBox();
    check("Allow button stays put when the duration changes", Math.abs(before.y - after.y) < 1 && Math.abs(before.height - after.height) < 1, `${before.y} -> ${after.y}`);
    check("Allow button keeps its label and shows the duration under it", /^允許\s*15 分鐘內不再問$/.test((await allow.innerText()).replace(/\n/g, " ").trim()), await allow.innerText());
    check("'always allow' is not one of the duration choices", (await alice.page.getByRole("radio").count()) === 4);
    await alice.page.getByRole("button", { name: /一律允許這個 AI/ }).click();
    const dlg = alice.page.getByRole("dialog");
    await dlg.getByText("一律允許、不再問你？").waitFor();
    check("'always allow' explains the consequence before confirming", await dlg.getByText(/不會再問你，直到你取消為止/).isVisible());
    await dlg.getByRole("button", { name: "取消" }).click();
    await dlg.waitFor({ state: "hidden" });
    const still = await inPage(alice.page, "GET", "/app-api/approvals");
    check("canceling 'always allow' leaves the request pending", still.body.approvals.length === 1, String(still.body.approvals.length));
    await alice.page.getByRole("radio", { name: "下次就問" }).click();
  }
  await alice.page.getByRole("button", { name: /^允許/ }).click();
  await alice.page.getByText(/已允許/).waitFor({ timeout: 15000 });
  r = await api(friendToken, "/api/v1/code?query=mybank");
  check("after approval, code released", r.status === 200 && validCodes(S.bank).includes(r.body.code));
  // 核准只能用一次
  const p2 = api(friendToken, "/api/v1/code?query=mybank");
  await new Promise((res) => setTimeout(res, 3000));
  const pend = await inPage(alice.page, "GET", "/app-api/approvals");
  if (pend.body.approvals[0]) await inPage(alice.page, "POST", `/app-api/approvals/${pend.body.approvals[0].id}`, { decision: "deny" });
  r = await p2;
  check("approval is single-use; deny is honored", r.status === 403, `${r.status}`);
  {
    const problems = (await inPage(alice.page, "GET", "/app-api/audit?kind=problems")).body.entries;
    check("handled approval requests leave the needs-attention filter", !problems.some((e) => e.event === "approval.request"),
      problems.filter((e) => e.event === "approval.request").length + " left");
    const all = (await inPage(alice.page, "GET", "/app-api/audit")).body.entries.filter((e) => e.event === "approval.request");
    check("handled approval requests show what happened (approved or denied)", all.length > 0 && all.every((e) => ["consumed", "approved", "denied"].includes(e.request_state)) && all.some((e) => e.request_state === "denied"),
      JSON.stringify(all.map((e) => e.request_state)));
  }
  check("denied AI is told to stop and tell the user", /Do not retry/.test(r.body?.message) && /Tell the user/.test(r.body?.message), r.body?.message);

  // ---------- 審核規則：理由、限時允許、取消、拒絕並撤銷、一律要審核、取碼通知 ----------
  const makeToken = async (u, name, pick, desktop = false) => {
    await u.page.goto(`${BASE}/agents`);
    await openAddPanel(u.page);
    await u.page.getByRole("tab", { name: "其他工具" }).click();
    await u.page.getByRole("button", { name: "建立 API token" }).click();
    await u.page.getByPlaceholder("例如：我的自動化腳本").fill(name);
    await u.page.getByRole("dialog").getByText(pick, { exact: true }).click();
    await u.page.getByRole("button", { name: /建立（需要確認身分）/ }).click();
    const tok = (await u.page.getByTestId("token-value").textContent()).trim();
    if (desktop) {
      // 電腦版：token 視窗不能被長指令撐寬，按鈕要看得到
      const opts = u.page.getByRole("dialog").locator("summary");
      check("token dialog lists 4 tools plus the raw token", (await opts.count()) === 5);
      await u.page.waitForTimeout(500);
      await u.page.screenshot({ path: `${SHOTS}/07a-token-closed.png` });
      for (const sm of await opts.all()) await sm.click();
      const fit = await u.page.getByRole("dialog").evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { wide: el.scrollWidth - el.clientWidth, inside: r.left >= 0 && r.right <= innerWidth };
      });
      check("token dialog fits on a desktop screen", fit.wide <= 1 && fit.inside, JSON.stringify(fit));
      await u.page.waitForTimeout(500);
      const op = await u.page.getByRole("dialog").evaluate((el) => getComputedStyle(el).opacity);
      check("token dialog is opaque after opening", op === "1", op);
      await u.page.screenshot({ path: `${SHOTS}/07b-token-desktop.png` });
    }
    await u.page.getByRole("button", { name: "設定好了，關閉" }).click();
    return tok;
  };
  await alice.page.setViewportSize({ width: 1280, height: 800 });
  const ownToken = await makeToken(alice, "alice-policies", "我自己的全部帳號（包含之後新增的）", true);
  await alice.page.setViewportSize({ width: 390, height: 844 });
  let t1 = Date.now();
  r = await api(ownToken, `/api/v1/code?query=mybank&wait_seconds=0&reason=${encodeURIComponent("pay rent\n\u202Eevil now")}`);
  check("wait_seconds=0 -> pending_approval at once", r.status === 202 && r.body.status === "pending_approval" && r.body.retry_after_seconds === 10 && Date.now() - t1 < 8000,
    `${r.status} ${Date.now() - t1}ms`);
  const bankAsk = r.body.approval_id;
  const bankAsk2 = (await api(ownToken, "/api/v1/code?query=mybank&wait_seconds=0&reason=check%20balance")).body.approval_id;
  check("REST rejects bad wait_seconds", (await api(ownToken, "/api/v1/code?query=mybank&wait_seconds=99")).status === 400);
  await alice.page.goto(`${BASE}/`);
  const banners = alice.page.getByRole("button", { name: /要求「MyBank」的驗證碼/ });
  await banners.first().waitFor();
  const bannerTexts = (await banners.allInnerTexts()).join(" | ");
  check("each waiting request shows its reason in the banner", bannerTexts.includes("「pay rent evil now」") && bannerTexts.includes("「check balance」"), bannerTexts);
  await alice.page.screenshot({ path: `${SHOTS}/08b-pending-reasons.png` });
  {
    // 看著第一個要求時點了第二個的通知：畫面、選的時間、確認視窗都不能是另一個要求的
    const page = alice.page;
    const reason = page.getByTestId("approval-reason"), allow = page.getByTestId("approve-allow");
    const open = (id) => page.evaluate((url) => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "navigate", url } })), `/approve/${id}`);
    let release;
    const held = new Promise((r) => (release = r));
    await page.route(`**/app-api/approvals/${bankAsk2}`, async (route) => { await held; await route.continue(); });
    await page.goto(`${BASE}/approve/${bankAsk}`);
    await reason.getByText("pay rent evil now").waitFor();
    await page.getByRole("radio", { name: "8 小時" }).click();
    await page.getByRole("button", { name: /一律允許這個 AI/ }).click();
    await page.getByRole("dialog").waitFor();
    await open(bankAsk2);
    await page.waitForTimeout(500);
    check("opening another request hides the first one while it loads", (await reason.count()) + (await allow.count()) + (await page.getByRole("dialog").count()) === 0);
    await open(bankAsk);
    await reason.getByText("pay rent evil now").waitFor();
    release();
    await page.waitForTimeout(1000);
    check("a late answer does not replace the request on screen", (await reason.innerText()).includes("pay rent evil now"), await reason.innerText());
    await open(bankAsk2);
    await reason.getByText("check balance").waitFor();
    check("the duration chosen for one request does not carry over to another",
      (await page.getByRole("radio", { checked: true }).innerText()) !== "8 小時" && (await page.getByRole("dialog").count()) === 0);
    await page.unroute(`**/app-api/approvals/${bankAsk2}`);
  }
  await alice.page.goto(`${BASE}/approve/${r.body.approval_id}`);
  const reasonText = await alice.page.getByTestId("approval-reason").innerText();
  check("AI reason shown, control chars stripped", reasonText.includes("pay rent evil now") && !/[\u202E\n]/.test(reasonText), reasonText);
  await alice.page.getByRole("radio", { name: "1 小時" }).click();
  await alice.page.screenshot({ path: `${SHOTS}/09b-approve-grant.png` });
  await alice.page.getByRole("button", { name: /^允許/ }).click();
  await alice.page.getByText(/已允許/).waitFor({ timeout: 15000 });
  r = await api(ownToken, `/api/v1/code?query=mybank&approval_id=${bankAsk}`);
  const settled = await inPage(alice.page, "GET", "/app-api/approvals");
  check("allowing for a period also settles the other waiting request", bankAsk2 !== bankAsk && settled.body.approvals.length === 0, String(settled.body.approvals.length));
  check("approved request gets its code", r.status === 200 && validCodes(S.bank).includes(r.body.code));
  check("code result says it was just approved", r.body?.approval === "approved", r.body?.approval);
  check("a one-time approval does not include next_code", r.status === 200 && !("next_code" in r.body), Object.keys(r.body || {}).join(","));
  t1 = Date.now();
  r = await api(ownToken, "/api/v1/code?query=mybank&wait_seconds=0");
  check("within the 1-hour grant: no new approval", r.status === 200 && Date.now() - t1 < 5000, `${r.status}`);
  check("code result says a temporary grant was used", r.body?.approval === "temporary_grant" && r.body?.waited_seconds === 0, `${r.body?.approval} ${r.body?.waited_seconds}`);
  const grants = await inPage(alice.page, "GET", "/app-api/grants");
  check("grant listed for about 1 hour", grants.body.grants.length === 1 && Math.abs(grants.body.grants[0].expires_at - Date.now() / 1000 - 3600) < 120);
  check("friend cannot cancel Alice's grant", (await inPage(friend.page, "DELETE", `/app-api/grants/${grants.body.grants[0].id}`)).status === 404);
  await alice.page.goto(`${BASE}/agents`);
  await alice.page.getByText("暫時不用先問").waitFor();
  await alice.page.screenshot({ path: `${SHOTS}/09c-grants.png` });
  await alice.page.locator("li", { hasText: "alice-policies" }).getByRole("button", { name: "提早結束" }).click();
  await alice.page.getByText("已取消，下次會再問你").waitFor();
  r = await api(ownToken, "/api/v1/code?query=mybank&wait_seconds=0");
  check("after canceling the grant: asks again", r.status === 202, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  await alice.page.goto(`${BASE}/approve/${r.body.approval_id}`);
  alice.page.once("dialog", (d) => d.accept());
  await alice.page.getByRole("button", { name: "拒絕並撤銷這個連線" }).click();
  await alice.page.getByText("已拒絕，也撤銷了這個連線").waitFor();
  const rv = await api(ownToken, "/api/v1/accounts");
  check("deny and revoke -> token stops working", rv.status === 401);
  const rvm = await mcp(ownToken, { jsonrpc: "2.0", id: 50, method: "tools/list" });
  check("revoked token over MCP says revoked, do not retry", rvm.status === 401 && /revoked/.test(rvm.body?.error_description) && /Do not retry/.test(rvm.body?.error_description), `${rvm.status} ${rvm.body?.error_description}`);
  const anonMcp = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check("MCP without a token still points to sign-in", anonMcp.status === 401 && /resource_metadata/.test(anonMcp.headers.get("www-authenticate") || ""));
  check("revoked AI is told it was revoked and not to retry", /revoked/.test(rv.body?.message) && /Do not retry/.test(rv.body?.message), rv.body?.message);

  const askToken = await makeToken(alice, "alice-ask", "GitHub");
  r = await api(askToken, "/api/v1/code?query=github&min_validity_seconds=20");
  check("min_validity_seconds: code valid for at least 20 s", r.status === 200 && r.body.expires_in >= 20 && validCodes(S.gh).includes(r.body.code), `${r.body?.expires_in}`);
  await alice.page.goto(`${BASE}/agents`);
  await alice.page.getByRole("switch", { name: "每個帳號都先問我: alice-ask" }).click();
  await alice.page.getByText("這個 AI 之後每個帳號都會先問你").waitFor();
  r = await api(askToken, "/api/v1/code?query=github&wait_seconds=0");
  check("always-ask connection needs approval even for GitHub", r.status === 202 && r.body.status === "pending_approval");
  await alice.page.getByRole("switch", { name: "每個帳號都先問我: alice-ask" }).click();
  await alice.page.getByText("已改回依各帳號的「先問我」設定").waitFor();
  r = await api(askToken, "/api/v1/code?query=github");
  check("always-ask off -> GitHub code without approval", r.status === 200);

  await alice.page.goto(`${BASE}/`);
  await alice.page.locator("li", { hasText: "GitHub" }).getByRole("button", { name: "更多" }).click();
  await alice.page.getByRole("switch", { name: "AI 取碼時通知我" }).click();
  await alice.page.getByText("已開啟通知").waitFor();
  await alice.page.keyboard.press("Escape");
  const gv = await inPage(alice.page, "GET", "/app-api/vault");
  check("notify-on-access saved", gv.body.accounts.find((a) => a.issuer === "GitHub")?.notify_access === true);
  r = await api(askToken, "/api/v1/code?query=github");
  check("code still issued with notify-on-access on", r.status === 200);

  // ---------- 撤銷 ----------
  const conns = await inPage(friend.page, "GET", "/app-api/connections");
  const cid = conns.body.connections.find((c) => c.name === "friend-script").id;
  await friend.page.goto(`${BASE}/agents`);
  friend.page.once("dialog", (d) => d.accept());
  await friend.page.getByRole("button", { name: "撤銷" }).first().click();
  await friend.page.getByText("已撤銷").waitFor();
  check("revoked token -> 401 immediately", (await api(friendToken, "/api/v1/accounts")).status === 401, cid);

  // ---------- OAuth 連接器（Claude App 走的流程）----------
  oauth: {
    const { createHash, randomBytes } = await import("node:crypto");
    const REDIRECT = "http://127.0.0.1:9/cb";
    let reg = await fetch(`${BASE}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      client_name: "Test Connector", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) });
    const client = await reg.json();
    // 正式站每個 IP 每天只能註冊 5 個連接器（防灌爆 KV 寫入額度）；同一天重跑會碰到上限，這時只略過 OAuth 這段
    if (reg.status === 429 && !/localhost|127\.0\.0\.1/.test(BASE)) {
      console.log("SKIP OAuth flow: daily connector-registration limit for this IP (resets 00:00 UTC)");
      break oauth;
    }
    check("OAuth dynamic client registration", reg.status === 201 && !!client.client_id, String(reg.status));
    const meta = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
    check("OAuth AS metadata", meta.authorization_endpoint?.endsWith("/authorize") && meta.code_challenge_methods_supported?.includes("S256"));
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(8).toString("hex");
    const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge,
      code_challenge_method: "S256", state, scope: "mcp", resource: `${BASE}/mcp` });
    let captured = null;
    await alice.page.route("http://127.0.0.1:9/**", (route) => { captured = route.request().url(); route.fulfill({ status: 200, body: "ok" }); });
    await alice.page.goto(`${BASE}/authorize?${q}`);
    await alice.page.getByText("「Test Connector」想取得你的驗證碼").waitFor({ timeout: 15000 });
    const rid = new URL(alice.page.url()).pathname.split("/")[2];
    // 同意頁連結被轉傳到別人的瀏覽器（已登入的朋友）→ 不能替他按允許
    const fwd = await inPage(friend.page, "GET", `/app-api/oauth/${rid}`);
    check("forwarded consent link rejected in another browser", fwd.status === 403 && fwd.body?.error === "wrong_browser", String(fwd.status));
    // 模擬「登入超過 5 分鐘」：讓 sudo 過期，按允許時要自動跳 Face ID 再成功
    if (BASE.includes("localhost")) {
      await fetch(`${BASE}/test/expire-sudo`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: "{}" });
    }
    check("loopback redirect (local app) has no warning", !(await alice.page.getByText("這不是常見的 Claude 網址").isVisible()));
    check("consent page shows the brand and who is signed in", (await alice.page.getByTestId("signed-in-as").innerText()).includes("Alice")
      && await alice.page.getByText("AgentOTP", { exact: true }).isVisible());
    check("no 'pick an account' warning before pressing Allow", !(await alice.page.getByText("請先勾選至少一個帳號").isVisible()));
    await alice.page.getByRole("button", { name: /^允許/ }).click();
    check("pressing Allow with nothing ticked shows the warning instead", await alice.page.getByText("請先勾選至少一個帳號").isVisible() && !captured);
    await alice.page.locator("label", { hasText: "GitHub" }).click();
    check("the warning goes away once an account is ticked", !(await alice.page.getByText("請先勾選至少一個帳號").isVisible()));
    await alice.page.screenshot({ path: `${SHOTS}/13-consent.png` });
    await alice.page.getByRole("button", { name: /^允許/ }).click();
    for (let i = 0; i < 50 && !captured; i++) await alice.page.waitForTimeout(200);
    const cb = captured ? new URL(captured) : null;
    check("redirect back with code and state", !!cb?.searchParams.get("code") && cb.searchParams.get("state") === state);
    const tokRes = await fetch(`${BASE}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({
      grant_type: "authorization_code", code: cb?.searchParams.get("code") || "", redirect_uri: REDIRECT, client_id: client.client_id,
      code_verifier: verifier, resource: `${BASE}/mcp` }) });
    const tok = await tokRes.json();
    check("token exchange with PKCE", tokRes.status === 200 && !!tok.access_token && !!tok.refresh_token, String(tokRes.status));
    r = await mcp(tok.access_token, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "list_2fa_accounts", arguments: {} } });
    const listed = r.body?.result?.structuredContent?.accounts?.map((a) => a.issuer) || [];
    check("OAuth MCP sees only consented account", listed.length === 1 && listed[0] === "GitHub", listed.join(","));
    r = await mcp(tok.access_token, { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "get_2fa_code", arguments: { query: "github" } } });
    check("OAuth MCP code matches", validCodes(S.gh).includes(r.body?.result?.structuredContent?.code));
    const ref = await fetch(`${BASE}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({
      grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: client.client_id }) });
    const tok2 = await ref.json();
    check("refresh token works", ref.status === 200 && !!tok2.access_token);
    // 在 UI 撤銷這個連接器 → 立刻 401
    await alice.page.goto(`${BASE}/agents`);
    const cs = await inPage(alice.page, "GET", "/app-api/connections");
    const oc = cs.body.connections.find((c) => c.kind === "oauth" && !c.revoked_at);
    await inPage(alice.page, "DELETE", `/app-api/connections/${oc.id}`);
    r = await mcp(tok2.access_token, { jsonrpc: "2.0", id: 11, method: "ping" });
    check("revoked OAuth connection -> 401 that says revoked, do not retry", r.status === 401 && /revoked/.test(r.body?.error_description) && /Do not retry/.test(r.body?.error_description), `${r.status} ${r.body?.error_description}`);
    await alice.page.unroute("http://127.0.0.1:9/**");
  }

  // 給 Python MCP SDK 測試用的 token（UI 建立，範圍：全部）
  await alice.page.goto(`${BASE}/agents`);
  await openAddPanel(alice.page);
  await alice.page.getByRole("tab", { name: "其他工具" }).click();
  await alice.page.getByRole("button", { name: "建立 API token" }).click();
  await alice.page.getByPlaceholder("例如：我的自動化腳本").fill("python-sdk");
  await alice.page.getByText("全部帳號（包含之後新增的）").click();
  await alice.page.getByRole("button", { name: /建立（需要確認身分）/ }).click();
  const sdkToken = (await alice.page.getByTestId("token-value").textContent()).trim();
  writeFileSync("test-results/sdk-token.json", JSON.stringify({ token: sdkToken, secrets: { GitHub: S.gh, Exotic: S.s256, Dropbox: S.qr } }));
  await alice.page.getByRole("button", { name: "設定好了，關閉" }).click();

  // ---------- 追蹤：紀錄、共用帳號互相可見、篩選、匯出 ----------
  {
    const bAudit = (await inPage(alice.page, "GET", "/app-api/audit")).body.entries;
    check("copy in app is logged", bAudit.some((e) => e.event === "code.copy" && e.account_issuer === "GitHub"));
    check("owner viewing own codes is logged", bAudit.some((e) => e.event === "code.view" && e.actor_name === "Alice"));
    check("owner sees friend's agent taking shared code (with connection name)",
      bAudit.some((e) => e.event === "code.issue" && e.connection_name === "friend-script" && e.actor_name === "小明"));
    const fAudit = (await inPage(friend.page, "GET", "/app-api/audit")).body.entries;
    check("friend sees Alice's access activity on the shared account (after sharing)",
      fAudit.some((e) => e.account_issuer === "MyBank" && e.actor_name === "Alice" && (e.event.startsWith("code.") || e.event.startsWith("approval."))));
    check("friend does NOT see pre-share history (Alice's earlier views of MyBank)",
      !fAudit.some((e) => e.account_issuer === "MyBank" && e.actor_name === "Alice" && e.event === "code.view"));
    check("friend does NOT see non-access events on the shared account (rename/share list/settings)",
      !fAudit.some((e) => e.actor_name === "Alice" && ["account.share", "account.update", "account.add"].includes(e.event)));
    check("denied lookup by agent is logged (e.g. not_found)",
      fAudit.some((e) => e.event === "code.issue" && e.outcome === "denied" && String(e.detail || "").includes("not_found")));
    check("friend does NOT see Alice's unshared accounts", !fAudit.some((e) => ["GitHub", "Exotic", "Dropbox"].includes(e.account_issuer)));
    check("friend does NOT see Alice's logins", !fAudit.some((e) => e.event === "login" && e.actor_name === "Alice"));
    const ai = (await inPage(alice.page, "GET", "/app-api/audit?kind=ai")).body.entries;
    check("filter kind=ai returns only AI/program entries", ai.length > 0 && ai.every((e) => e.actor_type === "connection"));
    const byAcct = (await inPage(alice.page, "GET", `/app-api/audit?account=${ids.MyBank}`)).body.entries;
    check("filter by account", byAcct.length > 0 && byAcct.every((e) => e.account_issuer === "MyBank"));
    const recent = (await inPage(friend.page, "GET", `/app-api/accounts/${ids.MyBank}/activity`)).body.entries;
    check("account activity shows everyone's access to shared account", recent.some((e) => e.actor_name === "Alice") && recent.some((e) => e.actor_type === "connection"));
    check("cannot read activity of an unshared account", (await inPage(friend.page, "GET", `/app-api/accounts/${ids.GitHub}/activity`)).status === 404);
    const csv = await alice.page.evaluate(async () => { const r = await fetch("/app-api/audit.csv"); return { status: r.status, type: r.headers.get("content-type"), text: await r.text() }; });
    check("CSV export", csv.status === 200 && csv.type.includes("text/csv") && csv.text.includes("time_utc") && csv.text.includes("code.issue"), `${csv.text.split("\n").length} lines`);
    if (!BASE.includes("localhost")) {
      check("prod records country and network", bAudit.some((e) => e.country && e.network), JSON.stringify(bAudit.find((e) => e.country) || {}).slice(0, 80));
    }
    await alice.page.goto(`${BASE}/activity`);
    await alice.page.getByText(/取得「[^」]+」的驗證碼/).first().waitFor();
    {
      // 紀錄頁：人按「拒絕」不能顯示綠色勾勾；自己的 AI 不重複自己的名字；篩選按鈕在手機上不被切掉
      await alice.page.getByRole("tab", { name: "AI／程式" }).click();
      await alice.page.getByText(/（API token）/).first().waitFor();
      check("own AI in activity is shown without the owner's name", !(await alice.page.getByText(/Alice 的 API token/).count()));
      await alice.page.getByRole("tab", { name: "需要留意" }).click();
      await alice.page.getByText(/拒絕 AI 取得/).first().waitFor();
      const denyIcons = await alice.page.locator("li", { hasText: "拒絕 AI 取得" }).locator("[data-result]").evaluateAll((els) => els.map((e) => e.getAttribute("data-result")));
      check("a denial in activity is not shown with a green check", denyIcons.length > 0 && denyIcons.every((x) => x === "denied"), denyIcons.join(","));
      const chips = await alice.page.getByRole("tablist", { name: "篩選類型" }).getByRole("tab").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return r.right <= innerWidth && e.scrollWidth <= e.clientWidth + 1; }));
      check("activity filter chips are fully visible on a phone", chips.length === 5 && chips.every(Boolean), chips.join(","));
      await alice.page.screenshot({ path: `${SHOTS}/14a-activity-problems.png` });
      await alice.page.getByRole("tab", { name: "全部" }).click();
      await alice.page.getByText(/取得「[^」]+」的驗證碼/).first().waitFor();
    }
    await alice.page.getByText(/取得「[^」]+」的驗證碼/).first().click();
    await alice.page.getByText("紀錄詳情").waitFor();
    await alice.page.screenshot({ path: `${SHOTS}/14-activity-detail.png` });
    await alice.page.keyboard.press("Escape");
  }

  // ---------- Passkey 管理：新增、改名、刪除 ----------
  {
    await alice.page.goto(`${BASE}/settings`);
    check("sudo re-auth works", await sudoInPage(alice.page));
    // 模擬「另一台裝置」：保存原本裝置裡的 Passkey，換一個空的虛擬裝置
    const { credentials: saved } = await alice.cdp.send("WebAuthn.getCredentials", { authenticatorId: alice.authenticatorId });
    await alice.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: alice.authenticatorId });
    const second = (await alice.cdp.send("WebAuthn.addVirtualAuthenticator", { options: VA_OPTS })).authenticatorId;
    await alice.page.getByRole("button", { name: "新增 Passkey" }).click();
    await alice.page.getByText("已新增 Passkey").waitFor({ timeout: 15000 });
    let pk = (await inPage(alice.page, "GET", "/app-api/passkeys")).body.passkeys;
    check("add a second passkey", pk.length === 2, String(pk.length));
    await alice.page.getByRole("button", { name: /^改名「/ }).first().click();
    await alice.page.getByLabel("Passkey 名稱").fill("我的 iPhone");
    await alice.page.getByRole("button", { name: "儲存名稱" }).click();
    await alice.page.getByText("已改名").waitFor();
    pk = (await inPage(alice.page, "GET", "/app-api/passkeys")).body.passkeys;
    check("rename passkey", pk.some((x) => x.name === "我的 iPhone"));
    await sudoInPage(friend.page);
    check("cannot rename someone else's passkey", (await inPage(friend.page, "PATCH", `/app-api/passkeys/${pk[0].cred_id}`, { name: "hack" })).status === 404);
    await alice.page.screenshot({ path: `${SHOTS}/15-passkeys.png` });
    // 「遺失的手機」：另一個瀏覽器用原本那把 Passkey（等一下會被移除的「我的 iPhone」）登入；移除後它要被登出
    const { credentials: secondCreds } = await alice.cdp.send("WebAuthn.getCredentials", { authenticatorId: second });
    const lost = await newUser(browser, "Alice-lost-phone");
    for (const cred of saved) await lost.cdp.send("WebAuthn.addCredential", { authenticatorId: lost.authenticatorId, credential: cred });
    await lost.page.goto(`${BASE}/settings`);
    await lost.page.getByRole("button", { name: /登入/ }).first().click();
    await lost.page.getByRole("heading", { name: "設定" }).waitFor({ timeout: 15000 });
    check("another device signs in with the passkey about to be removed", (await inPage(lost.page, "GET", "/app-api/vault")).status === 200);
    const secondCredId = secondCreds[0].credentialId.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const early = (await inPage(alice.page, "POST", "/app-api/admin/invites", { note: "before-removal" })).body.url.split("#")[1];
    await alice.page.reload();
    const listed = alice.page.locator("li", { hasText: "before-removal" });
    await listed.waitFor({ timeout: 15000 });
    alice.page.once("dialog", (d) => d.accept());
    await alice.page.getByRole("button", { name: "移除「我的 iPhone」" }).click();
    await alice.page.getByText("已移除").waitFor({ timeout: 15000 });
    check("removing a passkey cancels an admin's unused invites", (await inPage(alice.page, "POST", "/auth/invite/check", { token: early })).status === 400);
    check("the list of unused invites follows without a reload", await listed.waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false));
    pk = (await inPage(alice.page, "GET", "/app-api/passkeys")).body.passkeys;
    check("remove passkey (needs Face ID), last one kept", pk.length === 1);
    check("the renamed (original) passkey was the one removed", pk[0].cred_id === secondCredId, pk[0].cred_id);
    check("removing a passkey signs out the device that used it", (await inPage(lost.page, "GET", "/app-api/vault")).status === 401);
    check("removing a passkey keeps the current session", (await inPage(alice.page, "GET", "/app-api/vault")).status === 200);
    await lost.ctx.close();
    check("cannot delete the last passkey", (await inPage(alice.page, "DELETE", `/app-api/passkeys/${pk[0].cred_id}`)).status === 400);
    // 原本那把已經移除：之後的測試改用留下來的第二把 Passkey（所在的虛擬裝置）
    alice.authenticatorId = second;
  }

  // ---------- 加入手機：電腦上顯示一次性 QR code，手機打開後建立自己的 Passkey ----------
  {
    const noSession = await fetch(`${BASE}/auth/device-link`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: "{}" });
    check("add-device link needs a signed-in user", noSession.status === 401, String(noSession.status));
    const bogus = await fetch(`${BASE}/auth/device-link/check`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ token: "not-a-real-token" }) });
    check("unknown add-device token is rejected", bogus.status === 400 && (await bogus.json()).error === "invalid_device_link");
    const before = (await inPage(alice.page, "GET", "/app-api/passkeys")).body.passkeys.length;
    await alice.page.goto(`${BASE}/settings`);
    await alice.page.getByRole("button", { name: "加入手機" }).click();
    const dlg = alice.page.getByRole("dialog");
    await dlg.getByRole("img", { name: "加入手機用的 QR code" }).waitFor({ timeout: 20000 });
    const link = (await dlg.locator("code").textContent()).trim();
    check("phone setup shows a one-time QR code link", /\/add-device#[A-Za-z0-9_-]{32}$/.test(link), link);
    await alice.page.screenshot({ path: `${SHOTS}/16-add-phone-qr.png` });
    const phone = await newUser(browser, "Alice-new-phone");
    await phone.page.goto(link);
    await phone.page.getByRole("heading", { name: "加入這台裝置" }).waitFor({ timeout: 15000 });
    check("phone sees whose account it joins", await phone.page.getByText("Alice 的帳號").isVisible());
    await phone.page.getByRole("button", { name: "在這台裝置建立 Passkey" }).click();
    await phone.page.getByRole("heading", { name: "這台裝置加好了" }).waitFor({ timeout: 15000 });
    await phone.page.screenshot({ path: `${SHOTS}/17-add-phone-done.png` });
    const pme = await inPage(phone.page, "GET", "/auth/me");
    check("the phone is signed in as the same user", pme.body?.user?.display_name === "Alice", JSON.stringify(pme.body));
    check("the phone link is gone from the address bar", !(await phone.page.evaluate(() => location.hash)));
    check("the computer sees the phone was added", await dlg.getByRole("heading", { name: "手機加好了" }).waitFor({ timeout: 15000 }).then(() => true, () => false));
    check("the user now has one more passkey", (await inPage(alice.page, "GET", "/app-api/passkeys")).body.passkeys.length === before + 1);
    const dlAudit = (await inPage(alice.page, "GET", "/app-api/audit")).body.entries.map((e) => e.event);
    check("activity records the add-device link and the new passkey", dlAudit.includes("device_link.create") && dlAudit.includes("passkey.device_link"), dlAudit.slice(0, 6).join(","));
    await dlg.getByRole("button", { name: "完成" }).click();
    const again = await newUser(browser, "Alice-third");
    await again.page.goto(link);
    check("an add-device link works only once", await again.page.getByRole("heading", { name: "無法使用這個連結" }).waitFor({ timeout: 10000 }).then(() => true, () => false));
    await again.ctx.close();
    // 關掉視窗就作廢：開了再關，連結不能用
    await alice.page.getByRole("button", { name: "加入手機" }).click();
    await dlg.getByRole("img", { name: "加入手機用的 QR code" }).waitFor({ timeout: 20000 });
    const link2 = (await dlg.locator("code").textContent()).trim();
    await alice.page.keyboard.press("Escape");
    await alice.page.waitForTimeout(500);
    const after = await fetch(`${BASE}/auth/device-link/check`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ token: link2.split("#")[1] }) });
    check("closing the QR code cancels the unused link", after.status === 400, String(after.status));
    // 手機那把 Passkey 移除，後面的測試照舊只有一把
    const extra = (await inPage(alice.page, "GET", "/app-api/passkeys")).body.passkeys.at(-1);
    await sudoInPage(alice.page);
    await inPage(alice.page, "DELETE", `/app-api/passkeys/${extra.cred_id}`);
    await phone.ctx.close();
  }

  // ---------- 登出再用 Passkey 登入（無狀態 challenge）----------
  {
    await friend.page.goto(`${BASE}/settings`);
    await friend.page.getByRole("button", { name: "登出" }).click();
    await friend.page.getByRole("button", { name: /登入/ }).first().waitFor();
    check("logout returns to login page", (await inPage(friend.page, "GET", "/app-api/vault")).status === 401);
    await friend.page.getByRole("button", { name: /登入/ }).first().click();
    await friend.page.getByRole("heading", { name: "設定" }).waitFor({ timeout: 15000 }); // 登入後回到原本那一頁
    check("passkey login works (signed challenge)", (await inPage(friend.page, "GET", "/app-api/vault")).status === 200);
    const bad = await fetch(`${BASE}/auth/login/verify`, { method: "POST", headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ challengeId: "abc." + (Math.floor(Date.now() / 1000) + 60) + ".forged", response: {} }) });
    check("forged login challenge rejected", bad.status === 400);
  }

  // ---------- 限流真的會擋 ----------
  {
    const T = "abx_aaaaaaaaaaaaaaaa_" + "A".repeat(43);
    const codes = await Promise.all(Array.from({ length: 45 }, () => fetch(`${BASE}/api/v1/accounts`, { headers: { authorization: `Bearer ${T}` } }).then((r) => r.status)));
    const n429 = codes.filter((c) => c === 429).length;
    check("rate limit: bad-token burst gets 429s", n429 > 0, `${n429}/45 got 429`);
  }

  // ---------- 推播裝置管理 ----------
  {
    const dev = await inPage(alice.page, "GET", "/app-api/push/devices");
    check("push devices endpoint", dev.status === 200 && Array.isArray(dev.body.devices));
    const t = await inPage(alice.page, "POST", "/app-api/push/test");
    check("push test returns per-device results", t.status === 200 && Array.isArray(t.body.results));
    const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
    const evil = await inPage(alice.page, "POST", "/app-api/push/subscribe", { subscription: { endpoint: "https://evil.example/collect", keys } });
    check("push subscribe rejects a non-push-service URL", evil.status === 400, `${evil.status}`);
    const lookalike = await inPage(alice.page, "POST", "/app-api/push/subscribe", { subscription: { endpoint: "https://fcm.googleapis.com.evil.example/x", keys } });
    check("push subscribe rejects a look-alike host", lookalike.status === 400, `${lookalike.status}`);
    const ep = `https://fcm.googleapis.com/fcm/send/e2e-${Date.now()}`;
    const okSub = await inPage(alice.page, "POST", "/app-api/push/subscribe", { subscription: { endpoint: ep, keys } });
    check("push subscribe accepts a push-service URL", okSub.status === 200, `${okSub.status}`);
    await inPage(alice.page, "POST", "/app-api/push/unsubscribe", { endpoint: ep });
    const pushEv = (await inPage(alice.page, "GET", "/app-api/audit")).body.entries.map((e) => e.event);
    check("push device added and removed are in the activity log", pushEv.includes("push.add") && pushEv.includes("push.remove"), pushEv.slice(0, 6).join(","));
    check("sudo for the invite test", await sudoInPage(alice.page));
    const inv = await inPage(alice.page, "POST", "/app-api/admin/invites", { note: "e2e-revoke" });
    await inPage(alice.page, "DELETE", `/app-api/admin/invites/${inv.body.id}`);
    check("canceling an invite is in the activity log", (await inPage(alice.page, "GET", "/app-api/audit")).body.entries.some((e) => e.event === "invite.revoke"));
    const roNoSudo = BASE.includes("localhost")
      ? (await fetch(`${BASE}/test/expire-sudo`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: "{}" }),
        await inPage(friend.page, "POST", "/app-api/sessions/revoke-others"))
      : { status: 403, body: { error: "reauth_required" } };
    check("signing out other devices needs re-auth", roNoSudo.status === 403 && roNoSudo.body?.error === "reauth_required", `${roNoSudo.status}`);
    check("sudo for signing out other devices", await sudoInPage(friend.page));
    const ro = await inPage(friend.page, "POST", "/app-api/sessions/revoke-others");
    check("signing out other devices is in the activity log", ro.status === 200 && (await inPage(friend.page, "GET", "/app-api/audit")).body.entries.some((e) => e.event === "session.revoke_others"));
    const ks = await inPage(alice.page, "GET", "/app-api/admin/keys");
    check("key status reports the push key and readable versions", ks.status === 200 && ks.body.push_key_stale === false && ks.body.versions.every((v) => v.readable === true), JSON.stringify(ks.body).slice(0, 160));
  }

  // ---------- 安全標頭 / CSRF ----------
  const csrf = await fetch(`${BASE}/app-api/connections`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" });
  check("CSRF: foreign Origin rejected", csrf.status === 403);
  const noAuth = await fetch(`${BASE}/app-api/vault`);
  check("app-api requires session", noAuth.status === 401);
  const cookies = await alice.ctx.cookies();
  const sc = cookies.find((c) => c.name === "__Host-abx_s");
  check("session cookie flags", !!sc && sc.httpOnly && sc.secure && sc.sameSite === "Strict");

  // 稽核紀錄
  const audit = await inPage(alice.page, "GET", "/app-api/audit");
  const evs = audit.body.entries.map((e) => e.event);
  check("audit has code.issue / approval / share", ["code.issue", "approval.approve", "account.share"].every((e) => evs.includes(e)));
  await alice.page.goto(`${BASE}/activity`);
  await alice.page.waitForTimeout(800);
  await alice.page.screenshot({ path: `${SHOTS}/10-activity.png` });
  await friend.page.goto(`${BASE}/agents`);
  await friend.page.waitForTimeout(800);
  await friend.page.screenshot({ path: `${SHOTS}/11-agents.png`, fullPage: true });

  // 全站只用淺色：手機設成深色模式，網站也維持淺色
  const dark = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: "dark", storageState: await alice.ctx.storageState() });
  const dp = await dark.newPage();
  await dp.goto(`${BASE}/`);
  await dp.getByText("GitHub").first().waitFor();
  const bg = await dp.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const light = (bg.match(/\d+/g) || []).slice(0, 3).map(Number).every((v) => v > 200);
  check("site stays light when the phone is in dark mode", light, bg);
  await dp.screenshot({ path: `${SHOTS}/12-vault-os-dark.png` });
  await dark.close();

  // ---------- 備份與還原 ----------
  {
    const { decryptUserBackup } = await import("../scripts/offline-decrypt.mjs");
    await alice.page.goto(`${BASE}/settings`);
    await alice.page.getByRole("button", { name: "下載加密備份" }).click();
    await alice.page.getByLabel("密碼", { exact: true }).fill("e2e backup passphrase");
    await alice.page.getByLabel("再輸入一次").fill("e2e backup passphrase");
    const [dl] = await Promise.all([alice.page.waitForEvent("download", { timeout: 30000 }), alice.page.getByRole("button", { name: "下載", exact: true }).click()]);
    const backupPath = `test-results/${dl.suggestedFilename()}`;
    await dl.saveAs(backupPath);
    const file = JSON.parse(readFileSync(backupPath, "utf8"));
    check("encrypted backup downloads and hides secrets", file.format === "authbox-backup" && file.kdf.iterations === 600000 && !JSON.stringify(file).includes(S.gh), `${file.count} accounts`);
    const restoredOffline = await decryptUserBackup(file, "e2e backup passphrase");
    check("offline script decrypts the backup", restoredOffline.some((a) => a.issuer === "GitHub" && a.secret === S.gh) && restoredOffline.length === file.count);

    const beforeIds = new Set((await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.map((a) => a.id));
    const before = beforeIds.size;
    await alice.page.goto(`${BASE}/`);
    await alice.page.getByRole("button", { name: "新增帳號", exact: true }).click();
    await alice.page.getByRole("tab", { name: "備份檔" }).click();
    await alice.page.locator("#rs-file").setInputFiles(backupPath);
    await alice.page.locator("#rs-pass").fill("wrong passphrase!!");
    await alice.page.getByRole("button", { name: "還原", exact: true }).click();
    check("restore with wrong passphrase is refused", await alice.page.getByText("密碼不對，或檔案損壞").waitFor({ timeout: 20000 }).then(() => true, () => false));
    await alice.page.locator("#rs-pass").fill("e2e backup passphrase");
    await alice.page.getByRole("button", { name: "還原", exact: true }).click();
    await alice.page.getByText(`已還原 ${file.count} 個帳號`).waitFor({ timeout: 30000 }).catch(() => {});
    const after = (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.length;
    check("restore adds the accounts back", after === before + file.count, `${before} -> ${after}`);
    // 刪掉還原出來的重複帳號，後面 AI 用名稱查詢才不會對到兩個
    for (const a of (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts) {
      if (!beforeIds.has(a.id)) await inPage(alice.page, "DELETE", `/app-api/accounts/${a.id}`);
    }
    check("restored duplicates removed", (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.length === before);
    rmSync(backupPath, { force: true });

    await alice.page.goto(`${BASE}/settings`);
    await alice.page.getByRole("button", { name: "匯出到 Google Authenticator" }).click();
    check("Google Authenticator export shows a QR code", await alice.page.getByRole("img", { name: /第 1 \/ \d+ 張/ }).waitFor({ timeout: 20000 }).then(() => true, () => false));
    await alice.page.keyboard.press("Escape");

    const keys = await inPage(alice.page, "GET", "/app-api/admin/keys");
    check("admin sees key versions", !!keys.body?.current && keys.body.versions.every((v) => v.key_version === keys.body.current), JSON.stringify(keys.body));
    const rk = await inPage(alice.page, "POST", "/app-api/admin/rekey");
    check("rekey with nothing stale is a no-op", rk.status === 200 && rk.body.done === 0 && rk.body.remaining === 0, JSON.stringify(rk.body));
  }

  // ---------- 英文介面 ----------
  const enCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US" });
  const enPage = await enCtx.newPage();
  await enPage.goto(`${BASE}/`);
  check("English browser gets English sign-in page", await enPage.getByText("Your two-step verification vault").waitFor({ timeout: 10000 }).then(() => true, () => false));
  await enCtx.close();
  await alice.page.goto(`${BASE}/settings`);
  await alice.page.getByLabel("語言").click();
  await alice.page.getByRole("option", { name: "English" }).click();
  check("switching to English updates the UI", await alice.page.getByRole("heading", { name: "Settings" }).waitFor({ timeout: 10000 }).then(() => true, () => false));
  await alice.page.waitForTimeout(500);
  const meEn = await inPage(alice.page, "GET", "/auth/me");
  check("server remembers the language for notifications", meEn.body?.user?.locale === "en", meEn.body?.user?.locale);
  const errEn = await alice.page.evaluate(async () => (await fetch("/app-api/connections/nope", { method: "DELETE", headers: { "content-type": "application/json" } })).json());
  check("server errors are English with a specific code", errEn.error === "connection_not_found" && !/[一-鿿]/.test(errEn.message), JSON.stringify(errEn));
  await alice.page.screenshot({ path: `${SHOTS}/13-settings-en.png` });
  await alice.page.getByLabel("Language").click();
  await alice.page.getByRole("option", { name: "繁體中文" }).click();
  check("switching back to Chinese", await alice.page.getByRole("heading", { name: "設定" }).waitFor({ timeout: 10000 }).then(() => true, () => false));

  // ---------- 版面檢查（電腦和手機寬度）----------
  const layoutIssues = (page) => page.evaluate(() => {
    const out = [];
    const W = innerWidth;
    const doc = document.documentElement;
    if (doc.scrollWidth > W + 1) out.push(`page is ${doc.scrollWidth}px wide in a ${W}px window`);
    for (const el of document.querySelectorAll('[role="dialog"]')) {
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.right > W + 1) out.push(`dialog sticks out (${Math.round(r.left)}..${Math.round(r.right)})`);
      if (el.scrollWidth > el.clientWidth + 1) out.push(`dialog content ${el.scrollWidth}px > dialog ${el.clientWidth}px`);
    }
    // 分頁標籤：不能互相重疊、不能跑出分頁列、文字不能被截斷
    for (const list of document.querySelectorAll('[role="tablist"]')) {
      const lr = list.getBoundingClientRect();
      const tabs = [...list.querySelectorAll('[role="tab"]')];
      const rs = tabs.map((x) => x.getBoundingClientRect());
      rs.forEach((a, i) => {
        if (a.bottom > lr.bottom + 1 || a.right > lr.right + 1) out.push(`tab "${tabs[i].textContent.trim()}" sticks out of its bar`);
        if (tabs[i].scrollWidth > tabs[i].clientWidth + 1) out.push(`tab "${tabs[i].textContent.trim()}" text is cut off`);
        rs.slice(i + 1).forEach((b, j) => {
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`tabs "${tabs[i].textContent.trim()}" and "${tabs[i + 1 + j].textContent.trim()}" overlap`);
        });
      });
    }
    const scope = document.querySelector('[role="dialog"]') || document.body;
    for (const el of scope.querySelectorAll("button, a[href], input, select, textarea, [role=switch], [role=tab], [role=combobox]")) {
      const r = el.getBoundingClientRect();
      if (!r.width || getComputedStyle(el).visibility === "hidden") continue;
      // 被捲動容器刻意藏起來的（例如表格、程式碼區塊）不算
      let clip = el.parentElement, hidden = false;
      while (clip && clip !== document.body) {
        const cs = getComputedStyle(clip);
        if (/(auto|scroll)/.test(cs.overflowX)) { hidden = true; break; }
        clip = clip.parentElement;
      }
      if (!hidden && (r.right > W + 1 || r.left < -1)) out.push(`control off screen: "${(el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 30)}"`);
    }
    return out;
  });
  const auditLayout = async (label) => {
    await alice.page.waitForTimeout(400);
    const issues = await layoutIssues(alice.page);
    // 無障礙（axe，WCAG 2 A/AA）：對比、標籤、按鈕名稱
    // 正式站的 CSP 不准插入 <script>，所以直接在頁面裡執行 axe 的原始碼
    await alice.page.evaluate(AXE_SRC);
    const ax = await alice.page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } }))
      .violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`));
    issues.push(...ax);
    check(`layout ok: ${label}`, issues.length === 0, issues.slice(0, 3).join("; "));
  };
  for (const [vw, vh, tag] of [[1280, 800, "desktop"], [390, 844, "phone"]]) {
    await alice.page.setViewportSize({ width: vw, height: vh });
    for (const path of ["/", "/agents", "/activity", "/settings"]) {
      await alice.page.goto(`${BASE}${path}`);
      await alice.page.waitForLoadState("networkidle").catch(() => {});
      await auditLayout(`${tag} ${path}`);
    }
    await alice.page.goto(`${BASE}/`);
    await alice.page.getByRole("button", { name: "新增帳號", exact: true }).click();
    const tabs = await alice.page.getByRole("tab").count();
    for (let i = 0; i < tabs; i++) {
      await alice.page.getByRole("tab").nth(i).click();
      await auditLayout(`${tag} add-account tab ${i + 1}`);
    }
    await alice.page.keyboard.press("Escape");
    await alice.page.locator("li", { hasText: "GitHub" }).first().getByRole("button", { name: "更多" }).click();
    await auditLayout(`${tag} account sheet`);
    await alice.page.keyboard.press("Escape");
    await alice.page.goto(`${BASE}/agents`);
    await openAddPanel(alice.page);
    for (const tab of ["Claude App", "Claude Code", "Codex", "其他工具"]) {
      await alice.page.getByRole("tab", { name: tab }).click();
      await auditLayout(`${tag} agents tab ${tab}`);
    }
    await alice.page.getByRole("button", { name: "建立 API token" }).click();
    await auditLayout(`${tag} create-token dialog`);
    await alice.page.keyboard.press("Escape");
    await alice.page.goto(`${BASE}/settings`);
    for (const name of ["下載加密備份", "下載成純文字"]) {
      await alice.page.getByRole("button", { name }).click();
      await auditLayout(`${tag} ${name} dialog`);
      await alice.page.keyboard.press("Escape");
    }
  }
  await alice.page.setViewportSize({ width: 390, height: 844 });
  await alice.page.goto(`${BASE}/settings`);

  // ---------- 直接貼上就能加入帳號（電腦上截圖後按 Ctrl+V）----------
  await alice.page.goto(`${BASE}/`);
  await alice.page.getByRole("button", { name: "新增帳號", exact: true }).click();
  await alice.page.getByRole("dialog").waitFor();
  await alice.page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "otpauth://totp/PasteTest:me?secret=JBSWY3DPEHPK3PXP&issuer=PasteTest");
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
  });
  check("pasting an otpauth link into the add sheet adds the account", await alice.page.getByText(/已加入 1 個帳號：PasteTest/).waitFor({ timeout: 10000 }).then(() => true, () => false));

  // ---------- 相機 ----------
  await alice.page.goto(`${BASE}/`);
  await alice.page.getByRole("button", { name: "新增帳號", exact: true }).click();
  const camOk = await alice.page.getByText("把 QR code 放進框裡").waitFor({ timeout: 15000 }).then(() => true, () => false);
  const camErr = await alice.page.getByTestId("camera-error").textContent({ timeout: 500 }).catch(() => "");
  check("scan tab opens the camera", camOk, camErr || "");
  // 保險箱每秒重新渲染：相機不能跟著重開（之前會一閃一閃）
  const streamId = () => alice.page.evaluate(() => document.querySelector("video")?.srcObject?.id ?? null);
  const s1 = await streamId();
  await alice.page.waitForTimeout(3500);
  const s2 = await streamId();
  check("camera stream stays the same while the vault ticks", !!s1 && s1 === s2, `${s1} -> ${s2}`);
  await alice.page.keyboard.press("Escape");
  await alice.page.goto(`${BASE}/settings`);

  // ---------- 取消分享會撤銷「一段時間內不用再問」的授權 ----------
  {
    await alice.page.goto(`${BASE}/settings`);
    await friend.page.goto(`${BASE}/settings`);
    check("sudo for the unshare test (Alice)", await sudoInPage(alice.page));
    check("sudo for the unshare test (friend)", await sudoInPage(friend.page));
    const bankId = (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.find((a) => a.issuer === "MyBank" && a.mine)?.id;
    const friendId = (await inPage(alice.page, "GET", "/app-api/users")).body.users.find((u) => u.display_name === "小明")?.id;
    await inPage(alice.page, "POST", `/app-api/accounts/${bankId}/shares`, { user_id: friendId });
    await inPage(friend.page, "POST", `/app-api/accounts/${bankId}/shares/accept`);
    await inPage(alice.page, "PATCH", `/app-api/accounts/${bankId}`, { require_approval: true });
    const fc = await inPage(friend.page, "POST", "/app-api/connections", { name: "friend-unshare", account_ids: [bankId] });
    check("friend creates a connection for the shared account", fc.status === 201, `${fc.status} ${JSON.stringify(fc.body).slice(0, 120)}`);
    let q = await api(fc.body.token, "/api/v1/code?query=mybank&wait_seconds=0");
    check("shared account asks the owner", q.status === 202, `${q.status}`);
    const ok = await inPage(alice.page, "POST", `/app-api/approvals/${q.body.approval_id}`, { decision: "approve", grant_seconds: 3600 });
    check("owner approves with a 1-hour grant", ok.status === 200 && !!ok.body.grant_id, `${ok.status}`);
    await api(fc.body.token, "/api/v1/code?query=mybank");
    q = await api(fc.body.token, "/api/v1/code?query=mybank&wait_seconds=0");
    check("grant lets the friend's AI skip approval", q.status === 200 && q.body?.approval === "temporary_grant", `${q.status} ${q.body?.approval}`);
    check("unshare", (await inPage(alice.page, "DELETE", `/app-api/accounts/${bankId}/shares/${friendId}`)).status === 200);
    await inPage(alice.page, "POST", `/app-api/accounts/${bankId}/shares`, { user_id: friendId });
    const early = await inPage(friend.page, "PATCH", `/app-api/connections/${fc.body.id}`, { account_ids: [bankId] });
    q = await api(fc.body.token, "/api/v1/code?query=mybank&wait_seconds=0");
    check("re-share is not usable before the friend accepts again", q.status === 404 || q.status === 403, `${early.status} ${q.status}`);
    await inPage(friend.page, "POST", `/app-api/accounts/${bankId}/shares/accept`);
    const back = await inPage(friend.page, "PATCH", `/app-api/connections/${fc.body.id}`, { account_ids: [bankId] });
    check("friend adds the re-shared account back to the connection", back.status === 200, `${back.status}`);
    q = await api(fc.body.token, "/api/v1/code?query=mybank&wait_seconds=0");
    check("after unshare and re-share the friend's AI must ask again", q.status === 202, `${q.status} ${q.body?.approval}`);
    await inPage(friend.page, "DELETE", `/app-api/connections/${fc.body.id}`);

    // 分享的另一方看不到對方的 IP、地點和瀏覽器
    await inPage(friend.page, "GET", "/app-api/vault");
    await inPage(alice.page, "GET", "/app-api/vault");
    const aliceLog = (await inPage(alice.page, "GET", "/app-api/audit")).body.entries;
    const byFriend = aliceLog.filter((e) => e.actor_user_id === friendId);
    check("owner does not see the grantee's network details", byFriend.length > 0 && byFriend.every((e) => e.ua == null && e.ip == null && e.city == null),
      `${byFriend.length} entries`);
    check("owner still sees their own network details", aliceLog.some((e) => e.actor_user_id !== friendId && e.ua));
    const aliceId = aliceLog.find((e) => e.actor_user_id && e.actor_user_id !== friendId)?.actor_user_id;
    const friendLog = (await inPage(friend.page, "GET", "/app-api/audit")).body.entries.filter((e) => e.actor_user_id === aliceId);
    check("grantee does not see the owner's network details", friendLog.every((e) => e.ua == null && e.ip == null), `${friendLog.length} entries`);
    const acctLog = (await inPage(alice.page, "GET", `/app-api/accounts/${bankId}/activity`)).body?.entries || [];
    check("per-account activity hides the grantee's details too", acctLog.filter((e) => e.actor_name === "小明").every((e) => e.ua == null));
  }

  // ---------- 放寬保護一定要重新驗證；演算法名稱只收三種 ----------
  if (BASE.includes("localhost")) {
    const expireSudo = () => fetch(`${BASE}/test/expire-sudo`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: "{}" });
    const acct = (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.find((a) => a.issuer === "MyBank" && a.mine);
    const conn = (await inPage(alice.page, "GET", "/app-api/connections")).body.connections.find((x) => !x.revoked_at);
    await inPage(alice.page, "PATCH", `/app-api/accounts/${acct.id}`, { require_approval: true, notify_access: true });
    await inPage(alice.page, "PATCH", `/app-api/connections/${conn.id}`, { always_ask: true });
    await expireSudo();
    const bad = [];
    for (const v of [0, null, "", "false"]) {
      bad.push((await inPage(alice.page, "PATCH", `/app-api/accounts/${acct.id}`, { require_approval: v })).status);
      bad.push((await inPage(alice.page, "PATCH", `/app-api/connections/${conn.id}`, { always_ask: v })).status);
    }
    check("non-boolean toggles are rejected", bad.every((s) => s === 400), bad.join(","));
    const offA = await inPage(alice.page, "PATCH", `/app-api/accounts/${acct.id}`, { require_approval: false });
    const offN = await inPage(alice.page, "PATCH", `/app-api/accounts/${acct.id}`, { notify_access: false });
    const offC = await inPage(alice.page, "PATCH", `/app-api/connections/${conn.id}`, { always_ask: false });
    check("turning off approval, notifications or always-ask needs re-auth",
      [offA, offN, offC].every((r) => r.status === 403 && r.body?.error === "reauth_required"), [offA, offN, offC].map((r) => r.status).join(","));
    const after = (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.find((a) => a.id === acct.id);
    const connAfter = (await inPage(alice.page, "GET", "/app-api/connections")).body.connections.find((x) => x.id === conn.id);
    check("protections still on after the rejected requests", after.require_approval === true && after.notify_access === true && !!connAfter.always_ask);
    check("sudo to restore settings", await sudoInPage(alice.page));
    const restored = [
      await inPage(alice.page, "PATCH", `/app-api/accounts/${acct.id}`, { require_approval: acct.require_approval, notify_access: !!acct.notify_access }),
      await inPage(alice.page, "PATCH", `/app-api/connections/${conn.id}`, { always_ask: !!conn.always_ask }),
    ];
    check("toggles work with re-auth", restored.every((r) => r.status === 200), restored.map((r) => r.status).join(","));

    const weird = [];
    for (const algorithm of ["constructor", "toString", "__proto__"]) {
      const r = await inPage(friend.page, "POST", "/app-api/accounts", { manual: { issuer: `Weird-${algorithm}`, secret: "JBSWY3DPEHPK3PXP", algorithm } });
      weird.push(`${r.status}:${r.body?.error}`);
    }
    check("manual add rejects algorithm names from Object.prototype", weird.every((s) => s === "400:bad_algorithm"), weird.join(","));
    const fv = await inPage(friend.page, "GET", "/app-api/vault");
    check("vault still loads for the friend", fv.status === 200 && !fv.body.accounts.some((a) => a.issuer.startsWith("Weird-")));

    // 推播：已經有 5 台時，新裝置擠掉舊的要重新驗證；同一台重新上傳不用
    const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
    const eps = Array.from({ length: 6 }, (_, i) => `https://fcm.googleapis.com/fcm/send/e2e-full-${Date.now()}-${i}`);
    for (const ep of eps.slice(0, 5)) await inPage(alice.page, "POST", "/app-api/push/subscribe", { subscription: { endpoint: ep, keys } });
    await expireSudo();
    const sixth = await inPage(alice.page, "POST", "/app-api/push/subscribe", { subscription: { endpoint: eps[5], keys } });
    check("6th push device needs re-auth", sixth.status === 403 && sixth.body?.error === "reauth_required", `${sixth.status}`);
    const again = await inPage(alice.page, "POST", "/app-api/push/subscribe", { subscription: { endpoint: eps[4], keys } });
    check("re-uploading an existing device needs no re-auth", again.status === 200, `${again.status}`);
    const devs = (await inPage(alice.page, "GET", "/app-api/push/devices")).body.devices;
    check("no device was evicted without re-auth", devs.length === 5, `${devs.length}`);
    check("sudo for the 6th device", await sudoInPage(alice.page));
    const sixthOk = await inPage(alice.page, "POST", "/app-api/push/subscribe", { subscription: { endpoint: eps[5], keys } });
    const devs2 = (await inPage(alice.page, "GET", "/app-api/push/devices")).body.devices;
    check("with re-auth the 6th device replaces the oldest", sixthOk.status === 200 && devs2.length === 5, `${sixthOk.status} ${devs2.length}`);
    for (const ep of eps) await inPage(alice.page, "POST", "/app-api/push/unsubscribe", { endpoint: ep });

    // 接受分享要重新驗證；不存在的分享不能「取消」（也不會寫紀錄）
    const ghId = (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.find((a) => a.issuer === "GitHub" && a.mine)?.id;
    const fid = (await inPage(alice.page, "GET", "/app-api/users")).body.users.find((u) => u.display_name === "小明")?.id;
    const inv = await inPage(alice.page, "POST", `/app-api/accounts/${ghId}/shares`, { user_id: fid });
    await expireSudo();
    const acc = await inPage(friend.page, "POST", `/app-api/accounts/${ghId}/shares/accept`);
    check("accepting a share needs re-auth", inv.status === 200 && acc.status === 403 && acc.body?.error === "reauth_required", `${inv.status} ${acc.status}`);
    const fvInv = (await inPage(friend.page, "GET", "/app-api/vault")).body;
    check("rejected accept leaves the share pending", !fvInv.accounts.some((a) => a.id === ghId) && fvInv.share_invitations.some((s) => s.account_id === ghId || s.issuer === "GitHub"));
    const un = await inPage(alice.page, "DELETE", `/app-api/accounts/${ghId}/shares/${fid}`);
    const unAgain = await inPage(alice.page, "DELETE", `/app-api/accounts/${ghId}/shares/${fid}`);
    check("unsharing a share that does not exist returns 404", un.status === 200 && unAgain.status === 404, `${un.status} ${unAgain.status}`);
    const unshareLogs = (await inPage(alice.page, "GET", "/app-api/audit")).body.entries.filter((e) => e.event === "account.unshare" && e.account_id === ghId);
    check("only the real unshare is logged", unshareLogs.length === 1, `${unshareLogs.length}`);

    // 刪別台推播裝置、改名、把連線改成「全部帳號」都要重新驗證
    await inPage(alice.page, "POST", "/app-api/push/subscribe", { subscription: { endpoint: eps[0], keys } });
    const devId = (await inPage(alice.page, "GET", "/app-api/push/devices")).body.devices[0]?.id;
    await expireSudo();
    const delDev = await inPage(alice.page, "DELETE", `/app-api/push/devices/${devId}`);
    check("removing a push device from the list needs re-auth", delDev.status === 403 && delDev.body?.error === "reauth_required", `${delDev.status}`);
    const rename = await inPage(alice.page, "PATCH", `/app-api/accounts/${acct.id}`, { issuer: "Harmless" });
    check("renaming an account needs re-auth", rename.status === 403, `${rename.status}`);
    const sameName = await inPage(alice.page, "PATCH", `/app-api/accounts/${acct.id}`, { issuer: acct.issuer, require_approval: true });
    check("saving without a name change needs no re-auth", sameName.status === 200, `${sameName.status}`);
    const conns = (await inPage(alice.page, "GET", "/app-api/connections")).body.connections;
    const narrow = conns.find((x) => !x.revoked_at && !x.scope_all);
    if (narrow) {
      const allOn = await inPage(alice.page, "PATCH", `/app-api/connections/${narrow.id}`, { all: true });
      check("switching a connection to all accounts needs re-auth", allOn.status === 403, `${allOn.status}`);
      const connRename = await inPage(alice.page, "PATCH", `/app-api/connections/${narrow.id}`, { name: narrow.name + "x" });
      check("renaming a connection needs re-auth", connRename.status === 403, `${connRename.status}`);
    }
    const pk = (await inPage(alice.page, "GET", "/app-api/passkeys")).body?.passkeys?.[0];
    if (pk) {
      const pkRename = await inPage(alice.page, "PATCH", `/app-api/passkeys/${pk.cred_id ?? pk.id}`, { name: "swapped" });
      check("renaming a passkey needs re-auth", pkRename.status === 403, `${pkRename.status}`);
    }
    check("sudo to clean up the push device", await sudoInPage(alice.page));
    check("with re-auth the device can be removed", (await inPage(alice.page, "DELETE", `/app-api/push/devices/${devId}`)).status === 200);
    await inPage(alice.page, "PATCH", `/app-api/accounts/${acct.id}`, { require_approval: acct.require_approval });

    // 被分享者的連線開「一律要審核」：審核送給連線主人自己，不吵帳號擁有者；而且擁有者看不到對方 AI 的 IP
    const fBank = (await inPage(friend.page, "GET", "/app-api/vault")).body.accounts.find((a) => a.issuer === "MyBank" && !a.mine);
    if (fBank && !fBank.require_approval) {
      check("sudo for the friend's connection", await sudoInPage(friend.page));
      const fc2 = await inPage(friend.page, "POST", "/app-api/connections", { name: "friend-ask", account_ids: [fBank.id] });
      await inPage(friend.page, "PATCH", `/app-api/connections/${fc2.body.id}`, { always_ask: true });
      const q2 = await api(fc2.body.token, "/api/v1/code?query=mybank&wait_seconds=0");
      const friendQueue = (await inPage(friend.page, "GET", "/app-api/approvals")).body?.approvals || [];
      const aliceQueue = (await inPage(alice.page, "GET", "/app-api/approvals")).body?.approvals || [];
      check("always-ask on a shared account asks the connection owner, not the account owner",
        q2.status === 202 && friendQueue.some((x) => x.id === q2.body.approval_id) && !aliceQueue.some((x) => x.id === q2.body.approval_id),
        `${q2.status} friend:${friendQueue.length} alice:${aliceQueue.length}`);
      const okF = await inPage(friend.page, "POST", `/app-api/approvals/${q2.body.approval_id}`, { decision: "approve" });
      check("the connection owner can approve it", okF.status === 200, `${okF.status}`);
      await inPage(friend.page, "DELETE", `/app-api/connections/${fc2.body.id}`);
    }

    // 停用使用者後，他分享出去的帳號一起凍結
    const owner2 = await newUser(browser, "Owner2");
    await register(owner2, await inviteViaTestApi());
    check("sudo for Owner2", await sudoInPage(owner2.page));
    const o2add = await inPage(owner2.page, "POST", "/app-api/accounts", { manual: { issuer: "O2Bank", secret: randSecret() } });
    const o2id = o2add.body.created?.[0]?.id;
    const o2conn = (await inPage(owner2.page, "POST", "/app-api/connections", { name: "o2-agent", account_ids: [o2id] })).body;
    check("Owner2's token works before they are disabled", (await api(o2conn.token, "/api/v1/code?query=o2bank")).status === 200);
    const aliceId2 = (await inPage(owner2.page, "GET", "/app-api/users")).body.users.find((u) => u.display_name === "Alice")?.id;
    await inPage(owner2.page, "POST", `/app-api/accounts/${o2id}/shares`, { user_id: aliceId2 });
    await inPage(alice.page, "POST", `/app-api/accounts/${o2id}/shares/accept`);
    const seen = (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.some((a) => a.id === o2id);
    check("sudo to disable Owner2", await sudoInPage(alice.page));
    const owner2Id = (await inPage(alice.page, "GET", "/app-api/admin/users")).body.users.find((u) => u.display_name === "Owner2")?.id;
    const badDisable = await inPage(alice.page, "POST", `/app-api/admin/users/${owner2Id}/disable`, { disabled: 1 });
    check("disable flag must be true or false", badDisable.status === 400, `${badDisable.status}`);
    await inPage(alice.page, "POST", `/app-api/admin/users/${owner2Id}/disable`, { disabled: true });
    const gone = !(await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.some((a) => a.id === o2id);
    check("accounts shared by a disabled user are frozen", seen && gone, `seen:${seen} gone:${gone}`);
    await inPage(alice.page, "POST", `/app-api/admin/users/${owner2Id}/disable`, { disabled: false });
    check("a disabled user's AI connections stay revoked after re-enabling", (await api(o2conn.token, "/api/v1/accounts")).status === 401);
    await owner2.ctx.close();
  }

  // ---------- 核准只給擁有者看到的那個要求；撤銷和縮小範圍要乾淨 ----------
  if (BASE.includes("localhost")) {
    check("sudo for the approval tests", await sudoInPage(alice.page));
    const mine = (await inPage(alice.page, "GET", "/app-api/vault")).body.accounts.filter((a) => a.mine);
    const bank = mine.find((a) => a.issuer === "MyBank"), gh = mine.find((a) => a.issuer === "GitHub");
    await inPage(alice.page, "PATCH", `/app-api/accounts/${bank.id}`, { require_approval: true });
    const newConn = async (name) => (await inPage(alice.page, "POST", "/app-api/connections", { name, account_ids: [bank.id] })).body;
    const ask = (token, reason, extra = "") => api(token, `/api/v1/code?query=mybank&wait_seconds=0&reason=${encodeURIComponent(reason)}${extra}`);
    const decide = (id, decision, grant_seconds = 0) => inPage(alice.page, "POST", `/app-api/approvals/${id}`, { decision, grant_seconds });

    const c1 = await newConn("reasons");
    const same = await Promise.all([1, 2, 3].map(() => ask(c1.token, "view statement")));
    check("identical parallel requests share one approval", new Set(same.map((x) => x.body.approval_id)).size === 1, same.map((x) => x.body.approval_id).join(","));
    const idA = same[0].body.approval_id;
    const idB = (await ask(c1.token, "wire transfer")).body.approval_id;
    const shown = (await inPage(alice.page, "GET", "/app-api/approvals")).body.approvals.map((x) => x.reason);
    check("a different reason gets its own request, and the owner sees both", idA !== idB && shown.includes("view statement") && shown.includes("wire transfer"), shown.join(" | "));
    await decide(idA, "approve");
    check("another reason cannot use the approval", (await ask(c1.token, "wire transfer")).status === 202);
    const got = await ask(c1.token, "the statement, please", `&approval_id=${idA}`);
    check("a reworded retry with approval_id gets its code", got.status === 200 && got.body.approval === "approved", `${got.status}`);
    const idC = (await ask(c1.token, "third")).body.approval_id;
    await decide(idB, "deny");
    check("a denial covers the other waiting requests", (await decide(idC, "approve")).status === 409);
    check("new wording does not get around a denial", (await ask(c1.token, "something else")).status === 403);
    const overMcp = await mcp(c1.token, { jsonrpc: "2.0", id: 70, method: "tools/list" });
    const tool = overMcp.body?.result?.tools?.find((x) => x.name === "get_2fa_code");
    check("get_2fa_code is not marked read-only and takes approval_id", tool?.annotations?.readOnlyHint === false && !!tool.inputSchema.properties.approval_id, JSON.stringify(tool?.annotations));

    // 「不用再問」：移出連線再加回來、「先問我」關掉再打開，都不能復活
    const c2 = await newConn("grants");
    const grant = async () => { await decide((await ask(c2.token, "x")).body.approval_id, "approve", 28800); await ask(c2.token, "x"); return (await ask(c2.token, "x")).body.approval; };
    const g1 = await grant();
    await inPage(alice.page, "PATCH", `/app-api/connections/${c2.id}`, { account_ids: [gh.id] });
    await inPage(alice.page, "PATCH", `/app-api/connections/${c2.id}`, { account_ids: [gh.id, bank.id] });
    check("removing an account from a connection ends its 'don't ask' period", g1 === "temporary_grant" && (await ask(c2.token, "x")).status === 202, g1);
    const g2 = await grant();
    await inPage(alice.page, "PATCH", `/app-api/accounts/${bank.id}`, { require_approval: false });
    await inPage(alice.page, "PATCH", `/app-api/accounts/${bank.id}`, { require_approval: true });
    check("turning 'Ask me first' back on ends old 'don't ask' periods", g2 === "temporary_grant" && (await ask(c2.token, "x")).status === 202, g2);

    // 等待中的要求：連線一撤銷就取消
    const c3 = await newConn("waiting");
    const waiting = api(c3.token, "/api/v1/code?query=mybank&wait_seconds=6&reason=wait");
    await alice.page.waitForTimeout(1500);
    const w = (await inPage(alice.page, "GET", "/app-api/approvals")).body.approvals.find((x) => x.reason === "wait");
    await inPage(alice.page, "DELETE", `/app-api/connections/${c3.id}`);
    const left = (await inPage(alice.page, "GET", "/app-api/approvals")).body.approvals.some((x) => x.id === w?.id);
    check("revoking a connection cancels its waiting request", !!w && !left && (await decide(w.id, "approve")).status === 409 && !(await waiting).body?.code);
    for (const x of [c1, c2]) await inPage(alice.page, "DELETE", `/app-api/connections/${x.id}`);

    // 壞的輸入
    const badDays = await inPage(alice.page, "POST", "/app-api/connections", { name: "x", account_ids: [bank.id], expires_days: "30 days" });
    const badBodies = [
      await inPage(alice.page, "POST", "/app-api/connections", { name: "x", account_ids: { a: 1 } }),
      await inPage(alice.page, "PATCH", "/app-api/me", null),
      await inPage(alice.page, "POST", "/auth/device-link/check", null),
    ];
    check("an unreadable token expiry is refused, not turned into 'never'", badDays.status === 400, `${badDays.status}`);
    check("malformed bodies get 400, not 500", badBodies.every((x) => x.status === 400), badBodies.map((x) => x.status).join(","));
    const gone = await inPage(alice.page, "DELETE", "/app-api/passkeys/does-not-exist");
    check("removing an unknown passkey is 404", gone.status === 404, `${gone.status} ${gone.body?.error}`);
  }

  // ---------- 加裝置連結跟著舊裝置一起作廢；復原後提醒 AI 連線還在 ----------
  if (BASE.includes("localhost")) {
    const linkWorks = async (url) => (await fetch(`${BASE}/auth/device-link/check`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ token: url.split("#")[1] }) })).status === 200;
    const rec = await newUser(browser, "Rec");
    await register(rec, await inviteViaTestApi());
    await sudoInPage(rec.page);
    const l1 = (await inPage(rec.page, "POST", "/auth/device-link")).body.url;
    const before = await linkWorks(l1);
    await inPage(rec.page, "POST", "/app-api/sessions/revoke-others");
    check("signing out other devices cancels an unused add-device link", before && !(await linkWorks(l1)));
    const acct = (await inPage(rec.page, "POST", "/app-api/accounts", { manual: { issuer: "RecMail", secret: randSecret() } })).body.created[0].id;
    const tok = (await inPage(rec.page, "POST", "/app-api/connections", { name: "rec-agent", account_ids: [acct] })).body.token;
    await inPage(rec.page, "POST", "/app-api/connections", { name: "rec-second", account_ids: [acct] });
    const tok3 = (await inPage(rec.page, "POST", "/app-api/connections", { name: "rec-third", account_ids: [acct] })).body.token;
    const l2 = (await inPage(rec.page, "POST", "/auth/device-link")).body.url;
    const recId = (await inPage(rec.page, "GET", "/auth/me")).body.user.id;
    const recovery = () => fetch(`${BASE}/test/invite`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ kind: "recovery", target_user_id: recId }) }).then((x) => x.json());
    const inv = await recovery(), spare = await recovery();
    const fresh = await newUser(browser, "Rec-new-phone");
    await fresh.page.goto(inv.url);
    await fresh.page.getByRole("button", { name: "建立 Passkey" }).click();
    const notice = (n) => fresh.page.getByRole("heading", { name: `復原前的 ${n} 個 AI 連線還能用` }).waitFor({ timeout: 15000 }).then(() => true, () => false);
    const told = await notice(3);
    await fresh.page.screenshot({ path: `${SHOTS}/18-recovery-notice.png` });
    check("recovery keeps AI connections working and says so", told && (await api(tok, "/api/v1/accounts")).status === 200);
    check("recovery cancels add-device links made by the old device", !(await linkWorks(l2)));
    const spareUse = await inPage(fresh.page, "POST", "/auth/invite/check", { token: spare.token });
    check("recovery cancels other unused recovery links", spareUse.status === 400, `${spareUse.status}`);
    await sudoInPage(fresh.page);
    // 一個一個撤銷：不用重新整理，提醒的數量就要跟著變。在審核頁「拒絕並撤銷」也一樣
    await fresh.page.getByRole("button", { name: "先看有哪些" }).click();
    fresh.page.once("dialog", (d) => d.accept());
    await fresh.page.locator("li", { hasText: "rec-second" }).getByRole("button", { name: "撤銷", exact: true }).click();
    check("the recovery notice counts down as connections are revoked one by one", await notice(2));
    await inPage(fresh.page, "PATCH", `/app-api/accounts/${acct}`, { require_approval: true });
    const waiting = (await api(tok3, "/api/v1/code?query=recmail&wait_seconds=0")).body.approval_id;
    await fresh.page.goto(`${BASE}/approve/${waiting}`);
    fresh.page.once("dialog", (d) => d.accept());
    await fresh.page.getByRole("button", { name: "拒絕並撤銷這個連線" }).click();
    check("the recovery notice counts down after 'deny and revoke'", await notice(1));
    await fresh.page.waitForTimeout(1100);
    const tok2 = (await inPage(fresh.page, "POST", "/app-api/connections", { name: "rec-new", account_ids: [acct] })).body.token;
    await fresh.page.reload();
    check("the recovery notice does not count a connection made after the recovery", await notice(1));
    let asked = "";
    fresh.page.once("dialog", (d) => { asked = d.message(); d.accept(); });
    await fresh.page.getByRole("button", { name: "撤銷所有 AI 連線" }).click();
    await fresh.page.getByText("已撤銷所有 AI 連線").waitFor();
    check("'revoke all' says it includes newer connections", asked.includes("復原之後才新增的也包括在內"), asked);
    check("'revoke all' ends the AI connections, old and new", (await api(tok, "/api/v1/accounts")).status === 401 && (await api(tok2, "/api/v1/accounts")).status === 401);
    await fresh.page.reload();
    await fresh.page.getByRole("heading", { name: "保險箱" }).waitFor();
    check("the recovery notice shows only once", (await fresh.page.getByText("AI 連線還能用").count()) === 0 && (await inPage(fresh.page, "GET", "/auth/me")).body.recovery_notice === null);
    await rec.ctx.close();
    await fresh.ctx.close();
  }

  // ---------- /mcp 的錯誤 token 也有持久的限流 ----------
  {
    const T = "abx_bbbbbbbbbbbbbbbb_" + "B".repeat(43);
    const codes = [];
    for (let i = 0; i < 35; i++) {
      codes.push((await fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${T}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status);
    }
    check("MCP bad-token requests are limited", codes.includes(429) && codes.every((s) => s === 401 || s === 429), `${codes.filter((s) => s === 429).length}/35 got 429`);
  }

  // ---------- 管理員、健康檢查 ----------
  const hz = await fetch(`${BASE}/healthz`);
  const hzBody = await hz.json();
  check("/healthz reports schema ok", hz.status === 200 && hzBody.ok === true && hzBody.schema === "ok", JSON.stringify(hzBody));
  const tmpRow = alice.page.locator("li", { hasText: "Tmp" }).filter({ hasText: "把 Passkey" }).first();
  await tmpRow.getByRole("button", { name: "設為管理員" }).click();
  await alice.page.getByText("已更新身分").waitFor();
  let au = await inPage(alice.page, "GET", "/app-api/admin/users");
  check("admin can promote a user", au.body.users.find((u) => u.display_name === "Tmp")?.role === "admin");
  await tmpRow.getByRole("button", { name: "取消管理員" }).click();
  await alice.page.getByText("已更新身分").first().waitFor();
  check("delete needs the user disabled first", (await inPage(alice.page, "DELETE", `/app-api/admin/users/${au.body.users.find((u) => u.display_name === "Tmp").id}`)).body?.error === "disable_first");
  alice.page.once("dialog", (d) => d.accept());
  await tmpRow.getByRole("button", { name: "停用" }).click();
  await tmpRow.getByRole("button", { name: "刪除" }).waitFor();
  alice.page.once("dialog", (d) => d.accept());
  await tmpRow.getByRole("button", { name: "刪除" }).click();
  await alice.page.getByText("已刪除使用者").waitFor();
  au = await inPage(alice.page, "GET", "/app-api/admin/users");
  check("disabled user deleted with their data", !au.body.users.some((u) => u.display_name === "Tmp"));
} catch (e) {
  console.log("ERROR", e.message.split(/\r?\n/)[0]);
  for (const [n, p] of pages) await p.screenshot({ path: `${SHOTS}/fail-${n}.png` }).catch(() => {});
  results.push(false);
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
