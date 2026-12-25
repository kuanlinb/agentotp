// 網頁 App 的 API：移除裝置、停用使用者、復原之後，舊的權限要撤得乾淨
import { describe, expect, it, vi } from "vitest";
import { now } from "../../worker/lib/util";
import { newInstance, withApprovalAccount } from "./instance";

vi.mock("@cloudflare/workers-oauth-provider", () => ({ authorizationErrorRedirect: () => "" }));

describe("removing a passkey", () => {
  it("two at once cannot remove the last one", async () => {
    const t = newInstance();
    const u = await t.user("User");
    t.exec(`INSERT INTO passkeys (cred_id, user_id, public_key, name, created_at) VALUES ('second', ?, 'x', 'k', 1)`, u.id);
    t.interleave(/DELETE FROM passkeys/, () => u.api("DELETE", "/app-api/passkeys/second"));
    expect((await u.api("DELETE", `/app-api/passkeys/cred-${u.id}`)).body.error).toBe("last_passkey");
    expect(t.all(`SELECT cred_id FROM passkeys`)).toEqual([{ cred_id: `cred-${u.id}` }]);
  });
  it("changes nothing when it is refused", async () => {
    const t = newInstance();
    const u = await t.user("User");
    const other = await u.session();
    const token = (await u.api("POST", "/auth/device-link")).body.url.split("#")[1];
    expect((await u.api("DELETE", "/app-api/passkeys/nope")).body.error).toBe("passkey_not_found");
    expect((await u.api("DELETE", `/app-api/passkeys/cred-${u.id}`)).body.error).toBe("last_passkey");
    expect((await other("GET", "/app-api/passkeys")).status).toBe(200);
    expect((await other("POST", "/auth/device-link/check", { token })).status).toBe(200);
    expect(t.all(`SELECT 1 FROM audit_log WHERE event = 'passkey.remove'`)).toEqual([]);
  });
});

describe("a disabled user", () => {
  async function setup() {
    const t = newInstance();
    const admin = await t.user("Admin", "admin"), u = await t.user("User");
    const acct = await t.account(u.id, "Mail");
    const conn = (await u.api("POST", "/app-api/connections", { name: "u", account_ids: [acct] })).body.id;
    const setDisabled = (disabled: boolean) => admin.api("POST", `/app-api/admin/users/${u.id}/disable`, { disabled });
    return { t, u, setDisabled, ask: async () => (await t.ask(conn, acct)).status };
  }
  it("does not get the AI connections back when enabled again", async () => {
    const { setDisabled, ask } = await setup();
    await setDisabled(false); // 本來就沒有停用：什麼都不變
    expect(await ask()).toBe("ok");
    await setDisabled(true);
    await setDisabled(false);
    expect(await ask()).toBe("no_connection");
  });
  it("nor connections and sessions that an older version left when it disabled them", async () => {
    const { t, u, setDisabled, ask } = await setup();
    t.exec(`UPDATE users SET disabled_at = 1 WHERE id = ?`, u.id);
    await setDisabled(false);
    expect(await ask()).toBe("no_connection");
    expect((await u.api("GET", "/app-api/passkeys")).status).toBe(401);
  });
});

describe("after a recovery", () => {
  async function recovered() {
    const t = await withApprovalAccount();
    t.exec(`UPDATE connections SET created_at = ?`, now() - 120);
    t.exec(`UPDATE users SET recovery_notice_at = ?`, now() - 60);
    const fresh = (await t.owner.api("POST", "/app-api/connections", { name: "new", account_ids: [t.accountId] })).body.id as string;
    const notice = async () => (await t.owner.api("GET", "/auth/me")).body.recovery_notice;
    return { ...t, fresh, notice };
  }
  it("the notice counts only the connections from before it", async () => {
    const t = await recovered();
    expect(await t.notice()).toEqual({ connections: 1 });
    await t.owner.api("DELETE", `/app-api/connections/${t.connId}`);
    expect(await t.notice()).toBeNull();
  });
  it("the notice can be dismissed", async () => {
    const t = await recovered();
    await t.owner.api("POST", "/app-api/me/recovery-notice/dismiss");
    expect(await t.notice()).toBeNull();
  });
  it("'revoke all' ends every connection of that user only, and the notice", async () => {
    const t = await recovered();
    const other = await t.user("Other");
    const mail = await t.account(other.id, "Mail");
    const theirs = (await other.api("POST", "/app-api/connections", { name: "o", account_ids: [mail] })).body.id;
    await t.ask(t.connId, t.accountId);
    expect((await t.owner.api("POST", "/app-api/connections/revoke-all")).body).toEqual({ ok: true, revoked: 2 });
    expect(await t.notice()).toBeNull();
    for (const id of [t.connId, t.fresh]) expect((await t.ask(id, t.accountId)).status).toBe("no_connection");
    expect(t.all(`SELECT status FROM approvals`)).toEqual([{ status: "expired" }]);
    expect((await t.ask(theirs, mail)).status).toBe("ok");
  });
  it("signing in, connecting and 'revoke all' work before the notice's migration is applied", async () => {
    const t = await withApprovalAccount();
    t.exec(`ALTER TABLE users DROP COLUMN recovery_notice_at`);
    expect((await t.owner.api("GET", "/auth/me")).body).toMatchObject({ user: { id: t.owner.id }, recovery_notice: null });
    expect((await t.owner.api("POST", "/app-api/connections", { name: "x", account_ids: [t.accountId] })).status).toBe(201);
    expect((await t.owner.api("POST", "/app-api/connections/revoke-all")).body).toEqual({ ok: true, revoked: 2 });
  });
});
