// 核准流程：核准只給擁有者看到的那個要求；撤銷、縮小範圍、重新打開「先問我」之後不會復活
import { describe, expect, it, vi } from "vitest";
import { pendingId, withApprovalAccount } from "./instance";

vi.mock("@cloudflare/workers-oauth-provider", () => ({ authorizationErrorRedirect: () => "" }));

type T = Awaited<ReturnType<typeof withApprovalAccount>>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const reasons = async (t: T) => (await t.owner.api("GET", "/app-api/approvals")).body.approvals.map((x: { reason: string }) => x.reason).sort();

describe("an approval belongs to the request the owner saw", () => {
  it("a different reason gets its own request and cannot use the approval", async () => {
    const t = await withApprovalAccount();
    const a = pendingId(await t.ask(t.connId, t.accountId, { reason: "view statement" }));
    const b = pendingId(await t.ask(t.connId, t.accountId, { reason: "wire transfer" }));
    expect(await reasons(t)).toEqual(["view statement", "wire transfer"]);
    expect((await t.approve(a)).status).toBe(200);
    expect(pendingId(await t.ask(t.connId, t.accountId, { reason: "wire transfer" }))).toBe(b);
    expect((await t.ask(t.connId, t.accountId)).status).toBe("pending");
    expect(await t.ask(t.connId, t.accountId, { reason: "view  statement " })).toMatchObject({ status: "ok", approval: "approved" });
    expect(JSON.parse(t.one(`SELECT detail FROM audit_log WHERE event = 'code.issue' AND outcome = 'ok'`)!.detail)).toEqual({ approval_id: a });
  });
  it("a retry with approval_id works even if the reason was reworded", async () => {
    const t = await withApprovalAccount();
    const a = pendingId(await t.ask(t.connId, t.accountId, { reason: "view statement" }));
    expect(pendingId(await t.ask(t.connId, t.accountId, { reason: "see the statement", approvalId: a }))).toBe(a);
    await t.approve(a);
    expect(await t.ask(t.connId, t.accountId, { reason: "please, the statement", approvalId: a })).toMatchObject({ status: "ok", approval: "approved" });
    expect(pendingId(await t.ask(t.connId, t.accountId, { reason: "again", approvalId: a }))).not.toBe(a);
  });
  it("an expired approval_id becomes one new request and does not use another approval", async () => {
    const t = await withApprovalAccount();
    const old = pendingId(await t.ask(t.connId, t.accountId));
    t.exec(`UPDATE approvals SET expires_at = 1`);
    const approved = pendingId(await t.ask(t.connId, t.accountId));
    await t.approve(approved);
    const id = pendingId(await t.ask(t.connId, t.accountId, { approvalId: old }));
    expect([approved, old]).not.toContain(id);
    expect(pendingId(await t.ask(t.connId, t.accountId, { approvalId: old }))).toBe(id);
    expect(t.one(`SELECT status FROM approvals WHERE id = ?`, approved)!.status).toBe("approved");
  });
  it("approval_id from another connection is ignored", async () => {
    const t = await withApprovalAccount();
    const other = (await t.owner.api("POST", "/app-api/connections", { name: "other", account_ids: [t.accountId] })).body.id;
    const a = pendingId(await t.ask(t.connId, t.accountId, { reason: "x" }));
    await t.approve(a);
    expect(pendingId(await t.ask(other, t.accountId, { reason: "x", approvalId: a }))).not.toBe(a);
  });
  it("a one-time approval releases one code, without next_code", async () => {
    const t = await withApprovalAccount();
    await t.approve(pendingId(await t.ask(t.connId, t.accountId)), 900);
    const once = await t.ask(t.connId, t.accountId);
    expect(once).toMatchObject({ status: "ok", approval: "approved" });
    expect(once.status === "ok" && "next_code" in once.result).toBe(false);
    const granted = await t.ask(t.connId, t.accountId);
    expect(granted).toMatchObject({ status: "ok", approval: "temporary_grant", result: { next_code: expect.stringMatching(/^\d{6}$/) } });
  });
  it("identical parallel requests share one approval", async () => {
    const t = await withApprovalAccount();
    await Promise.all([1, 2, 3].map(() => t.ask(t.connId, t.accountId, { reason: "same" })));
    expect(t.all(`SELECT id FROM approvals`)).toHaveLength(1);
  });
});

describe("several requests waiting", () => {
  it("denying one denies the others, and new wording does not get around it", async () => {
    const t = await withApprovalAccount();
    const a = pendingId(await t.ask(t.connId, t.accountId, { reason: "one" }));
    const b = pendingId(await t.ask(t.connId, t.accountId, { reason: "two" }));
    expect((await t.decide(a, { decision: "deny" })).status).toBe(200);
    expect((await t.approve(b)).status).toBe(409);
    expect((await t.ask(t.connId, t.accountId, { reason: "three" })).status).toBe("denied");
    expect((await t.ask(t.connId, t.accountId, { reason: "four", approvalId: b })).status).toBe("denied");
    // 舊版程式只拒絕一筆，另一筆還在等
    t.exec(`UPDATE approvals SET status = 'pending' WHERE id = ?`, b);
    expect((await t.ask(t.connId, t.accountId, { reason: "two" })).status).toBe("denied");
  });
  it("a 'don't ask again' period also answers the others it covers", async () => {
    const t = await withApprovalAccount();
    const a = pendingId(await t.ask(t.connId, t.accountId, { reason: "one" }));
    const idle = pendingId(await t.ask(t.connId, t.accountId, { reason: "two" }));
    const waiting = t.ask(t.connId, t.accountId, { reason: "three", waitSeconds: 4 });
    await sleep(100);
    const { body } = await t.approve(a, 3600);
    expect(await reasons(t)).toEqual([]);
    expect(await waiting).toMatchObject({ status: "ok", approval: "temporary_grant" });
    // 那些要求本身沒有變成核准：授權結束後要重新問
    await t.owner.api("DELETE", `/app-api/grants/${body.grant_id}`);
    expect(pendingId(await t.ask(t.connId, t.accountId, { reason: "two", approvalId: idle }))).not.toBe(idle);
  }, 10_000);
  it("the period does not touch other connections or accounts", async () => {
    const t = await withApprovalAccount();
    const mail = await t.account(t.owner.id, "Mail", 1);
    const other = (await t.owner.api("POST", "/app-api/connections", { name: "other", account_ids: [t.accountId, mail] })).body.id;
    const a = pendingId(await t.ask(other, t.accountId, { reason: "one" }));
    await t.ask(other, mail, { reason: "other account" });
    await t.ask(t.connId, t.accountId, { reason: "other connection" });
    await t.approve(a, 3600);
    expect(await reasons(t)).toEqual(["other account", "other connection"]);
  });
  it("revoking the connection cancels them", async () => {
    const t = await withApprovalAccount();
    const id = pendingId(await t.ask(t.connId, t.accountId));
    expect((await t.owner.api("DELETE", `/app-api/connections/${t.connId}`)).status).toBe(200);
    expect(await reasons(t)).toEqual([]);
    expect((await t.approve(id)).status).toBe(409);
  });
  it("connecting the same OAuth app again cancels those of the connection it replaces", async () => {
    const t = await withApprovalAccount();
    await t.connectApp(t.owner.api, t.accountId);
    const old = t.one(`SELECT id FROM connections WHERE kind = 'oauth'`)!.id;
    const id = pendingId(await t.ask(old, t.accountId));
    await t.connectApp(t.owner.api, t.accountId);
    expect((await t.ask(old, t.accountId)).status).toBe("no_connection");
    expect((await t.approve(id)).status).toBe(409);
  });
  it("the code of a one-time approval is not about to expire", async () => {
    const t = await withApprovalAccount();
    await t.approve(pendingId(await t.ask(t.connId, t.accountId)));
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"], now: (Math.floor(Date.now() / 30_000) + 1) * 30_000 + 25_000 });
    try {
      const code = t.ask(t.connId, t.accountId, { minValiditySeconds: undefined });
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      await vi.advanceTimersByTimeAsync(6_000);
      const { result } = (await code) as { result: { expires_in: number } };
      expect(result.expires_in).toBeGreaterThan(20);
    } finally {
      vi.useRealTimers();
    }
  });
  it("an app whose id is a URL has the same id on every computer: the second one does not disconnect the first", async () => {
    const t = await withApprovalAccount();
    for (let i = 0; i < 2; i++) expect((await t.connectApp(t.owner.api, t.accountId, "claude.ai")).status).toBe(200);
    expect(t.all(`SELECT 1 FROM connections WHERE kind = 'oauth' AND revoked_at IS NULL`)).toHaveLength(2);
  });
});

describe("'don't ask again'", () => {
  /** 給了授權，而且當時按下的那次核准也用掉了 */
  async function granted(scope?: unknown) {
    const t = await withApprovalAccount();
    const patch = (body: unknown) => t.owner.api("PATCH", `/app-api/connections/${t.connId}`, body);
    if (scope) await patch(scope);
    await t.approve(pendingId(await t.ask(t.connId, t.accountId)), 28800);
    await t.ask(t.connId, t.accountId);
    expect(await t.ask(t.connId, t.accountId)).toMatchObject({ approval: "temporary_grant" });
    return { ...t, patch, other: await t.account(t.owner.id, "Other") };
  }
  it("does not come back when the account leaves the connection and is added again", async () => {
    for (const all of [false, true]) {
      const t = await granted(all ? { all } : undefined);
      await t.patch({ account_ids: [t.other] });
      expect((await t.ask(t.connId, t.accountId)).status).toBe("no_account");
      await t.patch(all ? { all } : { account_ids: [t.other, t.accountId] });
      expect((await t.ask(t.connId, t.accountId)).status).toBe("pending");
    }
  });
  it("does not come back when the account is unshared and shared again", async () => {
    const t = await withApprovalAccount();
    const friend = await t.user("Friend");
    await t.share(t.accountId, t.owner, friend);
    const conn = (await friend.api("POST", "/app-api/connections", { name: "f", account_ids: [t.accountId] })).body.id;
    await t.approve(pendingId(await t.ask(conn, t.accountId)), 28800);
    await t.owner.api("DELETE", `/app-api/accounts/${t.accountId}/shares/${friend.id}`);
    await t.share(t.accountId, t.owner, friend);
    // 不經過「改範圍」（那裡也會作廢授權），直接把帳號放回連線
    t.exec(`INSERT INTO connection_accounts (connection_id, account_id) VALUES (?, ?)`, conn, t.accountId);
    expect((await t.ask(conn, t.accountId)).status).toBe("pending");
  });
  it("stays when other accounts change, or 'Ask me first' is saved again", async () => {
    const t = await granted();
    await t.patch({ account_ids: [t.other, t.accountId] });
    await t.patch({ account_ids: [t.accountId] });
    await t.owner.api("PATCH", `/app-api/accounts/${t.accountId}`, { require_approval: true });
    expect(await t.ask(t.connId, t.accountId)).toMatchObject({ approval: "temporary_grant" });
  });
  it("ended early also ends its unused one-time approval", async () => {
    const t = await withApprovalAccount();
    const { body } = await t.approve(pendingId(await t.ask(t.connId, t.accountId)), 3600);
    await t.owner.api("DELETE", `/app-api/grants/${body.grant_id}`);
    expect((await t.ask(t.connId, t.accountId)).status).toBe("pending");
  });
  it("ends when a request is denied", async () => {
    const t = await withApprovalAccount();
    const a = pendingId(await t.ask(t.connId, t.accountId));
    // 舊版程式留下的狀態：已經有授權，同一個連線、同一個帳號還有一筆在等
    t.exec(`INSERT INTO approval_grants (id, owner_id, connection_id, account_id, created_at, expires_at) VALUES ('g', ?, ?, ?, 1, 9999999999)`, t.owner.id, t.connId, t.accountId);
    await t.decide(a, { decision: "deny" });
    expect((await t.ask(t.connId, t.accountId)).status).toBe("denied");
  });
});
