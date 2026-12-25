// 兩件事同時發生：檢查和寫入之間，另一個請求剛好撤銷、停用或改了設定。
// interleave() 在指定的寫入之前插進另一個請求，順序固定，不靠時間
import { describe, expect, it, vi } from "vitest";
import { now } from "../../worker/lib/util";
import { newInstance, pendingId, withApprovalAccount, type User } from "./instance";

vi.mock("@cloudflare/workers-oauth-provider", () => ({ authorizationErrorRedirect: () => "" }));
// 沒有真的驗證器：這裡只測驗證通過之後做的事
vi.mock("@simplewebauthn/server", async (original) => ({
  ...(await original<typeof import("@simplewebauthn/server")>()),
  verifyRegistrationResponse: async ({ response }: { response: { id: string } }) => ({
    verified: true,
    registrationInfo: { credential: { id: response.id, publicKey: new Uint8Array([1]), counter: 0 }, credentialDeviceType: "multiDevice", credentialBackedUp: true, aaguid: "" },
  }),
  verifyAuthenticationResponse: async () => ({ verified: true, authenticationInfo: { newCounter: 1 } }),
}));

type T = ReturnType<typeof newInstance>;
type A = Awaited<ReturnType<typeof withApprovalAccount>>;

const outcome = (r: ReturnType<T["ask"]>) => r.then((x) => x.status, (e) => e.code as string);
const released = (t: T) => t.all(`SELECT 1 FROM audit_log WHERE event = 'code.issue' AND outcome = 'ok'`).length;
// 每個請求換一個 IP：這裡不測每分鐘的限流
let ip = 0;
const post = async (t: T, path: string, body: unknown = {}) => {
  const r = await t.web.request(path, { method: "POST", headers: { "cf-connecting-ip": `198.51.100.${ip++ % 250}` }, body: JSON.stringify(body) }, t.env, t.ctx);
  return { status: r.status, cookie: r.headers.get("set-cookie"), body: (await r.json()) as any };
};
const creds = (t: T, u: User) => t.all(`SELECT cred_id FROM passkeys WHERE user_id = ? ORDER BY cred_id`, u.id).map((x) => x.cred_id);
const liveSessions = (t: T, u: User) => t.all(`SELECT cred_id FROM sessions WHERE user_id = ? AND revoked_at IS NULL`, u.id).map((x) => x.cred_id);
const addKey = (t: T, u: User, cred: string) => t.exec(`INSERT INTO passkeys (cred_id, user_id, public_key, name, created_at) VALUES (?, ?, 'x', 'k', 1)`, cred, u.id);

const invite = async (api: User["api"], body: unknown) => (await api("POST", "/app-api/admin/invites", body)).body.url.split("#")[1] as string;
/** 打開邀請或復原連結、開始建立 Passkey；回傳最後一步 */
async function open(t: T, token: string, cred: string) {
  const { challengeId } = (await post(t, "/auth/register/options", { token, display_name: cred })).body;
  return () => post(t, "/auth/register/verify", { challengeId, response: { id: cred } });
}
/** 打開加裝置連結；回傳最後一步 */
async function openDevice(t: T, token: string, cred: string) {
  const { challengeId } = (await post(t, "/auth/device-link/options", { token })).body;
  return () => post(t, "/auth/device-link/verify", { challengeId, response: { id: cred } });
}

describe("settings that change before the code is released", () => {
  /** 給碼的最後一步：寫下「已給碼」的紀錄 */
  const RELEASE = /INSERT INTO audit_log[^]*code\.issue/;
  const openAccount = async () => {
    const t = await withApprovalAccount();
    t.exec(`UPDATE accounts SET require_approval = 0`);
    return t;
  };
  const withGrant = async () => {
    const t = await withApprovalAccount();
    await t.approve(pendingId(await t.ask(t.connId, t.accountId)), 3600);
    await t.ask(t.connId, t.accountId);
    t.exec(`DELETE FROM audit_log`);
    return t;
  };
  it.each<[string, () => Promise<A>, (t: A) => unknown]>([
    ["'Ask me first' is turned on", openAccount, (t) => t.owner.api("PATCH", `/app-api/accounts/${t.accountId}`, { require_approval: true })],
    ["'always ask' is turned on", openAccount, (t) => t.owner.api("PATCH", `/app-api/connections/${t.connId}`, { always_ask: true })],
    ["the 'don't ask again' period is ended", withGrant, (t) => t.owner.api("DELETE", `/app-api/grants/${t.one(`SELECT id FROM approval_grants`)!.id}`)],
    ["that period runs out", withGrant, (t) => t.exec(`UPDATE approval_grants SET expires_at = ?`, now())],
  ])("the owner is asked when %s", async (_name, setup, change) => {
    const t = await setup();
    t.interleave(RELEASE, () => change(t));
    expect((await t.ask(t.connId, t.accountId)).status).toBe("pending");
    expect(released(t)).toBe(0);
  });
  it.each<[string, string, (t: A) => unknown]>([
    ["the connection is revoked", "invalid_token", (t) => t.owner.api("DELETE", `/app-api/connections/${t.connId}`)],
    ["the connection expires", "invalid_token", (t) => t.exec(`UPDATE connections SET expires_at = 1`)],
    ["the user is disabled", "invalid_token", (t) => t.exec(`UPDATE users SET disabled_at = 1`)],
    ["the account is removed from the connection", "not_found", (t) => t.exec(`DELETE FROM connection_accounts`)],
  ])("no code when %s", async (_name, code, change) => {
    const t = await openAccount();
    t.interleave(RELEASE, () => change(t));
    expect(await outcome(t.ask(t.connId, t.accountId))).toBe(code);
    expect(released(t)).toBe(0);
  });

  async function shared() {
    const t = await openAccount();
    const friend = await t.user("Friend");
    await t.share(t.accountId, t.owner, friend);
    const conn = (await friend.api("POST", "/app-api/connections", { name: "f", account_ids: [t.accountId] })).body.id as string;
    return { ...t, friend, conn };
  }
  it("no code for a shared account that is unshared, or whose owner is disabled", async () => {
    for (const change of [
      (t: Awaited<ReturnType<typeof shared>>) => t.owner.api("DELETE", `/app-api/accounts/${t.accountId}/shares/${t.friend.id}`),
      (t: Awaited<ReturnType<typeof shared>>) => t.exec(`UPDATE users SET disabled_at = 1 WHERE id = ?`, t.owner.id),
    ]) {
      const t = await shared();
      expect(await outcome(t.ask(t.conn, t.accountId))).toBe("ok");
      t.interleave(RELEASE, () => change(t));
      expect(await outcome(t.ask(t.conn, t.accountId))).toBe("not_found");
      expect(released(t)).toBe(1);
    }
  });
  it("'all accounts' does not include a shared account", async () => {
    const t = await shared();
    const edit = (body: unknown, api = t.friend.api) => api("PATCH", `/app-api/connections/${t.conn}`, body);
    await edit({ all: true, account_ids: [t.accountId] });
    t.interleave(RELEASE, () => edit({ all: true }));
    expect(await outcome(t.ask(t.conn, t.accountId))).toBe("not_found");
    expect(released(t)).toBe(0);
    const weak = await t.friend.session(undefined, false);
    expect((await edit({ all: true, account_ids: [t.accountId] }, weak)).body.error).toBe("reauth_required");
  });
  it("the grantee's own approval does not stand in for the account owner's", async () => {
    const t = await shared();
    await t.friend.api("PATCH", `/app-api/connections/${t.conn}`, { always_ask: true });
    const id = pendingId(await t.ask(t.conn, t.accountId));
    await t.friend.api("POST", `/app-api/approvals/${id}`, { decision: "approve" });
    t.interleave(RELEASE, () => t.owner.api("PATCH", `/app-api/accounts/${t.accountId}`, { require_approval: true }));
    const next = pendingId(await t.ask(t.conn, t.accountId, { approvalId: id }));
    expect(t.one(`SELECT owner_id FROM approvals WHERE id = ?`, next)!.owner_id).toBe(t.owner.id);
    expect(released(t)).toBe(0);
  });
});

describe("answering a request", () => {
  it("cannot give a 'don't ask again' period after 'always ask' was turned on", async () => {
    const t = await withApprovalAccount();
    const id = pendingId(await t.ask(t.connId, t.accountId));
    t.interleave(/INSERT INTO approval_grants/, () => t.owner.api("PATCH", `/app-api/connections/${t.connId}`, { always_ask: true }));
    expect((await t.approve(id, 3600)).status).toBe(409);
    expect((await t.owner.api("GET", "/app-api/grants")).body.grants).toEqual([]);
  });
  it("twice at once gives one period", async () => {
    const t = await withApprovalAccount();
    const id = pendingId(await t.ask(t.connId, t.accountId));
    t.interleave(/INSERT INTO approval_grants/, () => t.approve(id, 900));
    expect((await t.approve(id, 3600)).status).toBe(409);
    expect(t.all(`SELECT 1 FROM approval_grants`)).toHaveLength(1);
  });
  it("with a period also covers a request made at that moment", async () => {
    const t = await withApprovalAccount();
    const a = pendingId(await t.ask(t.connId, t.accountId, { reason: "one" }));
    t.interleave(/INSERT INTO approvals/, () => t.approve(a, 3600));
    expect(await t.ask(t.connId, t.accountId, { reason: "two" })).toMatchObject({ status: "ok", approval: "temporary_grant" });
    expect(t.all(`SELECT 1 FROM approvals WHERE status = 'pending'`)).toEqual([]);
  });
});

describe("two settings changes at once", () => {
  const patchAccount = (t: A, body: unknown, api = t.owner.api) => api("PATCH", `/app-api/accounts/${t.accountId}`, body);
  const patchConn = (t: A, body: unknown, api = t.owner.api) => api("PATCH", `/app-api/connections/${t.connId}`, body);

  it("each keeps what the other set on an account", async () => {
    const t = await withApprovalAccount();
    t.exec(`UPDATE accounts SET require_approval = 0`);
    t.interleave(/UPDATE accounts SET/, () => patchAccount(t, { require_approval: true, issuer: "New name" }));
    expect((await patchAccount(t, { notify_access: true })).status).toBe(200);
    expect(t.one(`SELECT require_approval, notify_access, issuer FROM accounts`)).toEqual({ require_approval: 1, notify_access: 1, issuer: "New name" });
  });
  it("turning a protection off needs a recent check, also when it was turned on a moment ago", async () => {
    const t = await withApprovalAccount();
    const weak = await t.owner.session(undefined, false);
    t.exec(`UPDATE accounts SET require_approval = 0`);
    t.interleave(/UPDATE accounts SET/, () => patchAccount(t, { require_approval: true }));
    expect((await patchAccount(t, { require_approval: false }, weak)).body.error).toBe("reauth_required");
    expect(t.one(`SELECT require_approval FROM accounts`)!.require_approval).toBe(1);

    t.interleave(/UPDATE connections SET/, () => patchConn(t, { always_ask: true }));
    expect((await patchConn(t, { always_ask: false }, weak)).body.error).toBe("reauth_required");
    expect(t.one(`SELECT always_ask FROM connections`)!.always_ask).toBe(1);
  });
  it("widening a connection needs a recent check, also when it was narrowed a moment ago; narrowing does not", async () => {
    const t = await withApprovalAccount();
    const weak = await t.owner.session(undefined, false);
    const other = await t.account(t.owner.id, "Other");
    for (const wide of [{ account_ids: [t.accountId, other] }, { all: true }]) {
      await patchConn(t, wide);
      t.interleave(/UPDATE connections SET/, async () => { expect((await patchConn(t, { account_ids: [other] }, weak)).status).toBe(200); });
      expect((await patchConn(t, wide, weak)).body.error).toBe("reauth_required");
      expect((await t.ask(t.connId, t.accountId)).status).toBe("no_account");
    }
  });
  it("an account that is unshared meanwhile does not enter the connection", async () => {
    const t = await withApprovalAccount();
    const friend = await t.user("Friend");
    const mine = await t.account(friend.id, "Mine");
    await t.share(t.accountId, t.owner, friend);
    t.interleave(/INSERT INTO connection_accounts/, () => t.owner.api("DELETE", `/app-api/accounts/${t.accountId}/shares/${friend.id}`));
    const { body } = await friend.api("POST", "/app-api/connections", { name: "f", account_ids: [mine, t.accountId] });
    expect(t.all(`SELECT account_id FROM connection_accounts WHERE connection_id = ?`, body.id)).toEqual([{ account_id: mine }]);
  });
  it("turning 'always ask' or 'Ask me first' back on ends 'don't ask again', also when it was on a moment ago", async () => {
    for (const [write, patch, key] of [[/UPDATE connections SET/, patchConn, "always_ask"], [/UPDATE accounts SET/, patchAccount, "require_approval"]] as const) {
      const t = await withApprovalAccount();
      await patch(t, { [key]: true });
      await t.approve(pendingId(await t.ask(t.connId, t.accountId)), 28800);
      await t.ask(t.connId, t.accountId);
      t.interleave(write, () => patch(t, { [key]: false }));
      expect((await patch(t, { [key]: true })).status).toBe(200);
      expect((await t.ask(t.connId, t.accountId)).status).toBe("pending");
    }
  });
});

describe("invites and recovery links", () => {
  async function setup() {
    const t = newInstance();
    const admin = await t.user("Admin", "admin"), u = await t.user("User");
    const link = () => invite(admin.api, { kind: "recovery", target_user_id: u.id });
    return { t, admin, u, link };
  }
  // 比較早送出的請求比較晚寫到資料庫：它手上的「現在」還停在另一個請求之前
  const later = async (run: () => Promise<{ status: number }>) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    try { expect((await run()).status).toBe(200); } finally { clock.mockRestore(); }
  };
  it("two recovery links used at once leave the passkey of the first one saved", async () => {
    const { t, u, link } = await setup();
    const a = await open(t, await link(), "key-a"), b = await open(t, await link(), "key-b");
    t.interleave(/DELETE FROM passkeys WHERE user_id = \? AND cred_id != \?/, () => later(b));
    expect((await a()).status).toBe(400);
    expect(creds(t, u)).toEqual(["key-b"]);
    expect(liveSessions(t, u)).toEqual(["key-b"]);
  });
  it("a link that is revoked in the middle of a recovery changes nothing", async () => {
    const { t, admin, u, link } = await setup();
    const finish = await open(t, await link(), "key-a");
    const id = t.one(`SELECT id FROM invites`)!.id;
    t.interleave(/INSERT INTO passkeys/, () => later(() => admin.api("DELETE", `/app-api/admin/invites/${id}`)));
    expect((await finish()).status).toBe(400);
    expect(creds(t, u)).toEqual([`cred-${u.id}`]);
    expect((await u.api("GET", "/app-api/passkeys")).status).toBe(200);
  });
  it("a join invite used twice makes one user", async () => {
    const { t, admin } = await setup();
    const token = await invite(admin.api, { kind: "join" });
    const a = await open(t, token, "Ann"), b = await open(t, token, "Bob");
    t.interleave(/INSERT INTO users/, b);
    expect((await a()).body.error).toBe("invite_used");
    expect(t.all(`SELECT display_name FROM users WHERE display_name IN ('Ann', 'Bob')`)).toEqual([{ display_name: "Bob" }]);
    expect(t.all(`SELECT cred_id FROM passkeys WHERE cred_id IN ('Ann', 'Bob')`)).toEqual([{ cred_id: "Bob" }]);
  });
  it("a recovery link stops working for good when the user is disabled", async () => {
    const { t, admin, u, link } = await setup();
    const token = await link();
    const finish = await open(t, token, "key-a");
    // 舊版程式停用使用者時不會作廢連結
    t.interleave(/INSERT INTO passkeys/, () => t.exec(`UPDATE users SET disabled_at = 1 WHERE id = ?`, u.id));
    expect((await finish()).status).toBe(400);
    expect((await admin.api("POST", "/app-api/admin/invites", { kind: "recovery", target_user_id: u.id })).body.error).toBe("enable_first");
    await admin.api("POST", `/app-api/admin/users/${u.id}/disable`, { disabled: false });
    expect((await post(t, "/auth/register/options", { token })).status).toBe(400);
    expect(creds(t, u)).toEqual([`cred-${u.id}`]);
    expect((await (await open(t, await link(), "key-b"))()).status).toBe(200);
  });
  it("the recovery notice counts a connection saved just before the recovery, not one made right after", async () => {
    const { t, u, link } = await setup();
    const finish = await open(t, await link(), "key-a");
    t.interleave(/INSERT INTO passkeys/, () => t.exec(`INSERT INTO connections (id, user_id, kind, name, scope_all, created_at) VALUES ('late', ?, 'token', 'late', 1, ?)`, u.id, now() + 5));
    expect((await finish()).status).toBe(200);
    const phone = await u.session("key-a");
    expect((await phone("POST", "/app-api/connections", { name: "new", all: true })).status).toBe(201);
    expect((await phone("GET", "/auth/me")).body.recovery_notice).toEqual({ connections: 1 });
  });

  /** 管理員 Lost 掉了一台裝置（lost）。它建立的連結都已經打開，只差最後一步：加裝置、新的管理員、自己的復原、別人的復原 */
  async function lostDevice() {
    const t = newInstance();
    const other = await t.user("Other", "admin"), lost = await t.user("Lost", "admin"), friend = await t.user("Friend");
    addKey(t, lost, "lost");
    const device = await lost.session("lost");
    const link = (await device("POST", "/auth/device-link")).body.url.split("#")[1];
    const finish = [
      await openDevice(t, link, "new-device"),
      await open(t, await invite(device, { kind: "join", role: "admin" }), "new-admin"),
      await open(t, await invite(device, { kind: "recovery", target_user_id: lost.id }), "new-lost"),
      await open(t, await invite(device, { kind: "recovery", target_user_id: friend.id }), "new-friend"),
    ];
    return { t, other, lost, device, finish };
  }
  type L = Awaited<ReturnType<typeof lostDevice>>;
  const setDisabled = ({ other, lost }: L, disabled: boolean) => other.api("POST", `/app-api/admin/users/${lost.id}/disable`, { disabled });
  it.each<[string, (s: L) => Promise<{ status: number }>, number[]]>([
    ["its passkey is removed", ({ lost }) => lost.api("DELETE", "/app-api/passkeys/lost"), [400, 400, 400, 400]],
    ["the other devices are signed out", ({ lost }) => lost.api("POST", "/app-api/sessions/revoke-others"), [400, 400, 400, 400]],
    ["the admin recovers", async ({ t, other, lost }) => (await open(t, await invite(other.api, { kind: "recovery", target_user_id: lost.id }), "recovered"))(), [400, 400, 400, 400]],
    ["the admin is disabled", (s) => setDisabled(s, true), [400, 400, 400, 400]],
    ["the admin is disabled for a while", async (s) => { await setDisabled(s, true); return setDisabled(s, false); }, [400, 400, 400, 400]],
    ["the admin role is taken away", ({ other, lost }) => other.api("PATCH", `/app-api/admin/users/${lost.id}`, { role: "user" }), [200, 400, 400, 400]],
    ["the admin was disabled by an older version and is deleted", ({ t, other, lost }) => {
      t.exec(`UPDATE users SET disabled_at = 1 WHERE id = ?`, lost.id);
      return other.api("DELETE", `/app-api/admin/users/${lost.id}`);
    }, [400, 400, 400, 400]],
  ])("the links made by a lost device stop working when %s", async (_name, change, expected) => {
    const s = await lostDevice();
    expect((await change(s)).status).toBe(200);
    const status = [];
    for (const f of s.finish) status.push((await f()).status);
    expect(status).toEqual(expected);
  });
  // 掉了的裝置也能按「登出其他裝置」：不能讓它擋掉別人給本人的復原連結
  it("a recovery link that someone else made for the user is not cancelled by the user's own devices", async () => {
    const { t, other, lost, device } = await lostDevice();
    const rescue = await open(t, await invite(other.api, { kind: "recovery", target_user_id: lost.id }), "rescued");
    expect((await device("POST", "/app-api/sessions/revoke-others")).status).toBe(200);
    expect((await device("DELETE", `/app-api/passkeys/cred-${lost.id}`)).status).toBe(200);
    expect((await rescue()).status).toBe(200);
    expect(creds(t, lost)).toEqual(["rescued"]);
    expect(liveSessions(t, lost)).toEqual(["rescued"]);
  });
});

describe("a device that is removed in the middle of a request", () => {
  it("gets no session from a sign-in", async () => {
    for (const change of [
      (_a: User, u: User) => u.api("DELETE", "/app-api/passkeys/lost"),
      (a: User, u: User) => a.api("POST", `/app-api/admin/users/${u.id}/disable`, { disabled: true }),
    ]) {
      const t = newInstance();
      const admin = await t.user("Admin", "admin"), u = await t.user("User");
      addKey(t, u, "lost");
      const { challengeId } = (await post(t, "/auth/login/options")).body;
      t.interleave(/INSERT INTO sessions/, () => change(admin, u));
      const r = await post(t, "/auth/login/verify", { challengeId, response: { id: "lost" } });
      expect([r.status, r.body.error, r.cookie]).toEqual([400, "unknown_credential", null]);
      expect(liveSessions(t, u)).not.toContain("lost");
    }
  });
  it("cannot confirm an identity check with the removed passkey", async () => {
    const t = newInstance();
    const u = await t.user("User");
    addKey(t, u, "lost");
    const weak = await u.session(undefined, false);
    const { challengeId } = (await weak("POST", "/auth/sudo/options")).body;
    t.interleave(/UPDATE sessions SET reauth_at/, () => u.api("DELETE", "/app-api/passkeys/lost"));
    expect((await weak("POST", "/auth/sudo/verify", { challengeId, response: { id: "lost" } })).status).toBe(400);
    expect((await weak("POST", "/app-api/sessions/revoke-others")).body.error).toBe("reauth_required");
  });

  type Late = { t: A; old: User["api"]; friend: User; request: string };
  const subscription = { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "k", auth: "a" } };
  it.each<[string, RegExp, (x: Late) => ReturnType<User["api"]>]>([
    ["make an API token", /INTO connections/, ({ t, old }) => old("POST", "/app-api/connections", { name: "late", account_ids: [t.accountId] })],
    ["connect an app", /INTO connections/, ({ t, old }) => t.connectApp(old, t.accountId)],
    ["widen a connection", /UPDATE connections/, ({ t, old }) => old("PATCH", `/app-api/connections/${t.connId}`, { all: true })],
    ["loosen an account", /UPDATE accounts/, ({ t, old }) => old("PATCH", `/app-api/accounts/${t.accountId}`, { require_approval: false })],
    ["share an account", /INTO shares/, ({ t, old, friend }) => old("POST", `/app-api/accounts/${t.accountId}/shares`, { user_id: friend.id })],
    ["allow a request", /UPDATE approvals/, ({ old, request }) => old("POST", `/app-api/approvals/${request}`, { decision: "approve", grant_seconds: 3600 })],
    ["turn notifications on", /INTO push_subs/, ({ old }) => old("POST", "/app-api/push/subscribe", { subscription })],
    ["make an add-device link", /INTO challenges[^]*device-link/, ({ old }) => old("POST", "/auth/device-link")],
    ["add a passkey", /INTO passkeys/, async ({ old }) => old("POST", "/auth/passkey/verify", { challengeId: (await old("POST", "/auth/passkey/options")).body.challengeId, response: { id: "added" } })],
    ["remove a passkey", /DELETE FROM passkeys/, ({ t, old }) => old("DELETE", `/app-api/passkeys/cred-${t.owner.id}`)],
    ["sign the others out", /UPDATE sessions SET revoked_at/, ({ old }) => old("POST", "/app-api/sessions/revoke-others")],
    ["make an invite", /INTO invites/, ({ old }) => old("POST", "/app-api/admin/invites", { kind: "join", role: "admin" })],
    ["change a role", /UPDATE users SET role/, ({ old, friend }) => old("PATCH", `/app-api/admin/users/${friend.id}`, { role: "admin" })],
  ])("cannot %s", async (_name, write, send) => {
    const t = await withApprovalAccount();
    const friend = await t.user("Friend");
    addKey(t, t.owner, "lost");
    const old = await t.owner.session("lost");
    const request = pendingId(await t.ask(t.connId, t.accountId));
    const saved = () => ["connections", "connection_accounts", "accounts", "shares", "approvals", "approval_grants", "push_subs", "challenges", "passkeys", "invites", "users", "sessions"]
      .map((table) => t.all(`SELECT * FROM ${table}`));
    let before: unknown;
    t.interleave(write, async () => { await t.owner.api("POST", "/app-api/sessions/revoke-others"); before = saved(); });
    const r = await send({ t, old, friend, request });
    expect([r.status, r.body.error]).toEqual([401, "unauthenticated"]);
    expect(saved()).toEqual(before);
  });
  it("is told that nothing was saved, even if the admin role is back a moment later", async () => {
    const t = newInstance();
    const boss = await t.user("Boss", "admin"), admin = await t.user("Admin", "admin");
    const role = (r: string) => boss.api("PATCH", `/app-api/admin/users/${admin.id}`, { role: r });
    t.interleave(/INSERT INTO invites/, async () => {
      await role("user");
      t.interleave(/FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash/, () => role("admin"));
    });
    expect((await admin.api("POST", "/app-api/admin/invites", { kind: "join" })).status).toBe(403);
    expect(t.all(`SELECT id FROM invites`)).toEqual([]);
  });
  it("adds no passkey with an add-device link that was cancelled", async () => {
    const t = newInstance();
    const u = await t.user("User");
    const finish = await openDevice(t, (await u.api("POST", "/auth/device-link")).body.url.split("#")[1], "added");
    t.interleave(/INSERT INTO passkeys/, () => u.api("POST", "/app-api/sessions/revoke-others"));
    expect((await finish()).body.error).toBe("invalid_device_link");
    expect(creds(t, u)).toEqual([`cred-${u.id}`]);
  });
});

it("connecting the same app twice at once leaves one connection", async () => {
  const t = newInstance();
  const u = await t.user("User");
  const acct = await t.account(u.id, "Mail");
  t.interleave(/INSERT INTO connections/, () => t.connectApp(u.api, acct));
  expect((await t.connectApp(u.api, acct)).status).toBe(200);
  const active = t.all(`SELECT id FROM connections WHERE revoked_at IS NULL`);
  expect(active).toHaveLength(1);
  expect((await t.ask(active[0].id, acct)).status).toBe("ok");
});
