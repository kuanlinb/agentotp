// /auth/setup/status 要說清楚根金鑰的狀態（沒設定、不能用、正常），而且不能洩漏金鑰本身
import { describe, expect, it } from "vitest";
import { setup } from "../../worker/routes/setup";

const ROOT = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64url");
const LEGACY = JSON.stringify({ "1": Buffer.from(Array.from({ length: 32 }, (_, i) => 255 - i)).toString("base64") });

/** 假的 D1：只回答「有沒有管理員」 */
const fakeDb = (hasAdmin: boolean) => ({
  prepare: () => {
    const stmt = { bind: () => stmt, first: async () => (hasAdmin ? { 1: 1 } : null) };
    return stmt;
  },
});

async function status(env: Record<string, unknown>, hasAdmin = false) {
  const res = await setup.request("/status", {}, { DB: fakeDb(hasAdmin), ...env });
  return { status: res.status, text: await res.text() };
}

describe("setup status: root secret state", () => {
  it("missing secret is reported, not a server error", async () => {
    const r = await status({});
    expect(r.status).toBe(200);
    const body = JSON.parse(r.text);
    expect(body).toMatchObject({ needs_setup: true, root_secret: false, root_secret_state: "missing", recover_enabled: false });
  });
  it("too short secret is invalid, and the value never appears in the response", async () => {
    const secret = "short-secret-value-XYZ";
    const r = await status({ AGENTOTP_SECRET: secret });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toMatchObject({ root_secret: false, root_secret_state: "invalid", root_secret_error: "root_secret_short" });
    expect(r.text).not.toContain(secret);
  });
  it("a broken previous secret is also reported instead of a 500", async () => {
    const r = await status({ AGENTOTP_SECRET: ROOT, AGENTOTP_SECRET_PREVIOUS: "nope" });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).root_secret_state).toBe("invalid");
    expect(r.text).not.toContain("nope");
  });
  it("valid secret: ok, and the old boolean still works", async () => {
    const body = JSON.parse((await status({ AGENTOTP_SECRET: ROOT })).text);
    expect(body).toMatchObject({ needs_setup: true, root_secret: true, root_secret_state: "ok" });
    expect(body.root_secret_error).toBeUndefined();
  });
  it("a password-manager secret with symbols is accepted", async () => {
    const body = JSON.parse((await status({ AGENTOTP_SECRET: "p@ss-W0rd!with#symbols&is^long*enough(43+)ok" })).text);
    expect(body.root_secret_state).toBe("ok");
  });
  it("legacy ENC_KEYS-only deployment keeps working (state ok, no setup key)", async () => {
    const body = JSON.parse((await status({ ENC_KEYS: LEGACY }, true)).text);
    expect(body).toMatchObject({ needs_setup: false, root_secret: false, root_secret_state: "ok", recover_enabled: false });
  });
  it("after setup, recovery is offered when the secret is fine", async () => {
    const body = JSON.parse((await status({ AGENTOTP_SECRET: ROOT }, true)).text);
    expect(body).toMatchObject({ needs_setup: false, root_secret_state: "ok", recover_enabled: true });
  });
});
