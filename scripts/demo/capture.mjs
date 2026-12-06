// Captures the real screens and API responses for the README demo (docs/demo.gif).
// Needs a fresh local instance: npm run dev:setup -- --force, local migrations, `vite dev` with TEST_MODE=1.
// Usage: node scripts/demo/capture.mjs [BASE]   → writes test-results/demo/*.png and capture.json
import { chromium } from "@playwright/test";
import { createHmac, hkdfSync, randomInt } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = (process.argv[2] || "http://localhost:5173").replace(/\/+$/, "");
const OUT = "test-results/demo";
mkdirSync(OUT, { recursive: true });

const randSecret = () => Array.from({ length: 32 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[randomInt(32)]).join("");
const rootSecret = readFileSync(".dev.vars", "utf8").match(/^AGENTOTP_SECRET="?([^"\n]+)/m)[1];

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "en-US" });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });

const inPage = (method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body]);

// Re-authentication (sudo) inside the page, same as tests/e2e.mjs
const sudo = () => page.evaluate(async () => {
  const d = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)).buffer;
  const e = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const post = (p, b) => fetch(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b ?? {}) }).then((r) => r.json());
  const { challengeId, options } = await post("/auth/sudo/options");
  const c = await navigator.credentials.get({ publicKey: { ...options, challenge: d(options.challenge), allowCredentials: (options.allowCredentials || []).map((x) => ({ ...x, id: d(x.id) })) } });
  const r = c.response;
  return (await post("/auth/sudo/verify", { challengeId, response: { id: c.id, rawId: e(c.rawId), type: c.type, clientExtensionResults: {}, authenticatorAttachment: c.authenticatorAttachment,
    response: { authenticatorData: e(r.authenticatorData), clientDataJSON: e(r.clientDataJSON), signature: e(r.signature), userHandle: r.userHandle ? e(r.userHandle) : undefined } } })).ok === true;
});

try {
  // First-run setup with the local root secret, then register the owner
  await page.goto(`${BASE}/`);
  await page.getByLabel("Root secret").fill(rootSecret);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/invite#/, { timeout: 15000 });
  await page.getByLabel("Your name").fill("Alex");
  await page.getByRole("button", { name: "Create passkey" }).click();
  await page.getByRole("heading", { name: "Vault" }).waitFor({ timeout: 15000 });

  // A few realistic accounts (random secrets, example.com addresses)
  const accounts = [
    ["GitHub", "alex@example.com"], ["AWS", "alex@example.com"], ["Google", "alex@example.com"],
    ["Stripe", "alex@example.com"], ["Cloudflare", "alex@example.com"],
  ];
  const added = await inPage("POST", "/app-api/accounts", { uris: accounts.map(([issuer, name]) =>
    `otpauth://totp/${issuer}:${encodeURIComponent(name)}?secret=${randSecret()}&issuer=${issuer}`) });
  if (added.status >= 300) throw new Error(`add accounts: ${added.status} ${JSON.stringify(added.body)}`);
  const vault = await inPage("GET", "/app-api/vault");
  const gh = vault.body.accounts.find((a) => a.issuer === "GitHub");

  // "Ask me first" on GitHub (needs re-auth), and an agent token for GitHub only
  if (!(await sudo())) throw new Error("sudo failed");
  let r = await inPage("PATCH", `/app-api/accounts/${gh.id}`, { require_approval: true });
  if (r.status >= 300) throw new Error(`approval switch: ${r.status} ${JSON.stringify(r.body)}`);
  r = await inPage("POST", "/app-api/connections", { name: "Coding agent", account_ids: [gh.id] });
  if (r.status !== 201) throw new Error(`token: ${r.status} ${JSON.stringify(r.body)}`);
  const token = r.body.token;

  // Start right after a 30 s TOTP step begins: the vault screen and the agent then show the same code,
  // and it still has most of its time left
  while ((Date.now() / 1000) % 30 > 1) await page.waitForTimeout(200);

  await page.reload();
  await page.getByText("GitHub").first().waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/1-vault.png` });

  // The agent asks over MCP and waits up to 25 s for the owner
  const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_2fa_code", arguments: { query: "github", reason: "Sign in to GitHub to merge PR #42", wait_seconds: 25 } } };
  const t0 = Date.now();
  const pending = fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(call) })
    .then(async (res) => ({ status: res.status, body: await res.json(), ms: Date.now() - t0 }));

  await page.waitForTimeout(2500);
  await page.reload();
  const banner = page.getByText(/asked for the code for/);
  await banner.waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/2-banner.png` });
  await banner.click();
  const allow = page.getByRole("button", { name: /^Allow/ });
  await allow.waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/3-approve.png` });
  const box = await allow.boundingBox();
  await allow.click();
  await page.getByText(/^Approved\./).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/4-approved.png` });

  const result = await pending;
  console.log(JSON.stringify(result, null, 1));
  writeFileSync(`${OUT}/capture.json`, JSON.stringify({ call: call.params, result, allowButton: box }, null, 1));
  if (result.body?.result?.structuredContent?.status !== "ok") throw new Error("agent did not get the code");
  console.log("capture ok");
} finally {
  await browser.close();
}
