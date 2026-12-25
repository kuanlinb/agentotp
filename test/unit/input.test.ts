// 壞的輸入回 400；名稱不收看不見的字元
import { describe, expect, it, vi } from "vitest";
import { toMigrationUris } from "../../shared/backup";
import { loadActiveConnection } from "../../worker/lib/core";
import { handleRest } from "../../worker/routes/agent";
import { newInstance, withApprovalAccount } from "./instance";

vi.mock("@cloudflare/workers-oauth-provider", () => ({ authorizationErrorRedirect: () => "" }));

describe("input checks", () => {
  it("token expiry must be a whole number of days from 0 to 3650", async () => {
    const t = await withApprovalAccount();
    const make = (expires_days: unknown) => t.owner.api("POST", "/app-api/connections", { name: "x", account_ids: [t.accountId], expires_days });
    for (const bad of [null, "30 days", -5, 1.5, 3651]) expect((await make(bad)).status, String(bad)).toBe(400);
    for (const ok of [0, 30]) expect((await make(ok)).status, String(ok)).toBe(201);
    expect(t.all(`SELECT 1 FROM connections WHERE expires_at IS NOT NULL`)).toHaveLength(1);
  });
  it("a reason longer than 200 characters is refused and asks nobody", async () => {
    const t = await withApprovalAccount();
    const conn = (await loadActiveConnection(t.env, t.connId))!;
    const ask = (reason: string) => handleRest(new Request(`https://otp.test/api/v1/code?query=MyBank&wait_seconds=0&reason=${reason}`), t.env, t.ctx, conn);
    await expect(ask("a".repeat(201))).rejects.toMatchObject({ status: 400, code: "invalid_argument" });
    expect(t.all(`SELECT 1 FROM approvals`)).toHaveLength(0);
    expect((await ask("a".repeat(200))).status).toBe(202);
  });
  it("malformed bodies are 400, not 500", async () => {
    const t = await withApprovalAccount();
    const bad: [string, string, unknown][] = [
      ["PATCH", "/app-api/me", null],
      ["PATCH", "/app-api/me", "{not json"],
      ["PATCH", `/app-api/accounts/${t.accountId}`, []],
      ["POST", "/auth/login/verify", null],
      ["POST", "/app-api/connections", { name: "x", account_ids: [1] }],
      ["POST", "/app-api/connections", { name: "x", all: "false" }],
      ["POST", "/app-api/push/subscribe", { subscription: { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: {}, auth: [] } } }],
    ];
    for (const [m, path, body] of bad) expect((await t.owner.api(m, path, body)).status, `${m} ${path}`).toBe(400);
  });
  it("one account without a usable name does not stop the rest of a Google Authenticator export", async () => {
    const t = newInstance();
    const u = await t.user("User");
    const entry = (issuer: string) => ({ issuer, label: "", secret: "JBSWY3DPEHPK3PXP", algorithm: "SHA1" as const, digits: 6, period: 30 });
    const r = await u.api("POST", "/app-api/accounts", { uris: toMigrationUris([entry("First"), entry("\u200b"), entry("Last")]) });
    expect(r.body.created.map((a: { issuer: string }) => a.issuer)).toEqual(["First", "Last"]);
    expect(r.body.failed).toMatchObject([{ code: "missing_name" }]);
  });
  it("invisible characters are removed from new names, and stored names are left alone", async () => {
    const t = await withApprovalAccount();
    const hidden = "My\u200bMail\u{e0041}\u202e";
    const conn = await t.owner.api("POST", "/app-api/connections", { name: hidden, account_ids: [t.accountId] });
    expect(t.one(`SELECT name FROM connections WHERE id = ?`, conn.body.id)!.name).toBe("MyMail");
    const made = await t.owner.api("POST", "/app-api/accounts", { manual: { issuer: hidden, label: hidden, secret: "JBSWY3DPEHPK3PXP" } });
    expect(made.body.created[0]).toMatchObject({ issuer: "MyMail", label: "MyMail" });
    t.exec(`UPDATE accounts SET issuer = ? WHERE id = ?`, hidden, t.accountId);
    await t.owner.api("PATCH", `/app-api/accounts/${t.accountId}`, { issuer: hidden, notify_access: true });
    expect(t.one(`SELECT issuer FROM accounts WHERE id = ?`, t.accountId)!.issuer).toBe(hidden);
  });
});
