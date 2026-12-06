import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyUser } from "../../worker/lib/push";
import type { Env } from "../../worker/env";

const b64u = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as ArrayBuffer).toString("base64url");

async function subscription(id: string, endpoint: string) {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { id, endpoint, p256dh: b64u(pub), auth: b64u(crypto.getRandomValues(new Uint8Array(16))), failures: 0, ua: "iPhone" };
}

/** 假的 D1：記錄執行過的 SQL */
function fakeDb(rows: unknown[]) {
  const executed: string[] = [];
  const stmt = (sql: string) => ({
    bind: () => stmt(sql),
    all: async () => ({ results: rows }),
    first: async () => null,
    run: async () => { executed.push(sql); return { meta: { changes: 1 } }; },
  });
  return { db: { prepare: (sql: string) => stmt(sql) }, executed };
}

async function env(rows: unknown[]) {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const { db, executed } = fakeDb(rows);
  const e = {
    DB: db, ORIGIN: "https://x.example",
    VAPID_PUBLIC_KEY: b64u(await crypto.subtle.exportKey("raw", kp.publicKey)),
    VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://x.example",
  } as unknown as Env;
  return { e, executed };
}

afterEach(() => vi.unstubAllGlobals());

describe("notifyUser", () => {
  it("keeps the subscription on 401/403 (server misconfig), deletes only on 404/410", async () => {
    const rows = [await subscription("a", "https://push.example/a"), await subscription("b", "https://push.example/b")];
    const { e, executed } = await env(rows);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response("x", { status: url.endsWith("/a") ? 403 : 410 })));
    const results = await notifyUser(e, "u1", { title: "t", body: "b", url: "/" });
    expect(results.map((r) => [r.id, r.status, r.ok])).toEqual([["a", 403, false], ["b", 410, false]]);
    const deletes = executed.filter((s) => s.startsWith("DELETE"));
    expect(deletes).toHaveLength(1); // 只有 410 那台
    expect(executed.some((s) => s.includes("failures = failures + 1"))).toBe(true);
  });

  it("returns ok per device and sends an aes128gcm payload", async () => {
    const { e } = await env([await subscription("a", "https://push.example/a")]);
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const results = await notifyUser(e, "u1", { title: "t", body: "b", url: "/" });
    expect(results[0]).toMatchObject({ ok: true, status: 201 });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const headers = new Headers(init.headers);
    expect(headers.get("content-encoding")).toBe("aes128gcm");
    expect(headers.get("authorization")).toMatch(/^vapid t=/);
  });

  it("no VAPID keys → no-op", async () => {
    const { e } = await env([]);
    expect(await notifyUser({ ...e, VAPID_PUBLIC_KEY: undefined } as Env, "u", { title: "", body: "", url: "/" })).toEqual([]);
  });
});
