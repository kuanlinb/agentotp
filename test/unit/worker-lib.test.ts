import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "../../worker/lib/crypto";
import { cleanReason, findAccount, hasPushDevice, ipKey, pendingMessage } from "../../worker/lib/core";
import { csvCell } from "../../worker/lib/csv";
import type { Env } from "../../worker/env";

const key = (seed: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + seed) & 255)).toString("base64");
const env = (current: string, keys: Record<string, string>) => ({ ENC_KEYS: JSON.stringify(keys), ENC_KEY_CURRENT: current }) as unknown as Env;

describe("crypto", () => {
  const e = env("1", { "1": key(1) });
  it("round-trips", async () => {
    const enc = await encryptSecret(e, "acc1", "userA", "JBSWY3DPEHPK3PXP");
    expect(await decryptSecret(e, { id: "acc1", owner_id: "userA", ...enc })).toBe("JBSWY3DPEHPK3PXP");
  });
  it("AAD binds account id and owner (moving ciphertext fails)", async () => {
    const enc = await encryptSecret(e, "acc1", "userA", "SECRET");
    await expect(decryptSecret(e, { id: "acc2", owner_id: "userA", ...enc })).rejects.toThrow();
    await expect(decryptSecret(e, { id: "acc1", owner_id: "userB", ...enc })).rejects.toThrow();
  });
  it("random IV every time", async () => {
    const a = await encryptSecret(e, "x", "u", "S");
    const b = await encryptSecret(e, "x", "u", "S");
    expect(a.iv).not.toBe(b.iv);
    expect(a.secret_ct).not.toBe(b.secret_ct);
  });
  it("old key version still decrypts after rotation", async () => {
    const old = await encryptSecret(e, "acc1", "u", "OLD");
    const rotated = env("2", { "1": key(1), "2": key(2) });
    expect(await decryptSecret(rotated, { id: "acc1", owner_id: "u", ...old })).toBe("OLD");
    expect((await encryptSecret(rotated, "acc2", "u", "NEW")).key_version).toBe("2");
  });
  it("missing key version is an error", async () => {
    const enc = await encryptSecret(e, "acc1", "u", "S");
    await expect(decryptSecret(env("9", { "9": key(9) }), { id: "acc1", owner_id: "u", ...enc })).rejects.toThrow();
  });
});

describe("findAccount", () => {
  const list = [
    { id: "a1", issuer: "GitHub", label: "work" },
    { id: "a2", issuer: "GitHub", label: "personal" },
    { id: "a3", issuer: "Google", label: "me@gmail.com" },
  ];
  it("by id, exact label, partial match", () => {
    expect(findAccount(list, "a3").id).toBe("a3");
    expect(findAccount(list, "PERSONAL").id).toBe("a2");
    expect(findAccount(list, "gmail").id).toBe("a3");
  });
  it("ambiguous and not found", () => {
    expect(() => findAccount(list, "git")).toThrow(/matches several/);
    expect(() => findAccount(list, "nope")).toThrow(/No account matches "nope" among/);
    expect(() => findAccount(list, "  ")).toThrow();
  });
});

describe("ipKey", () => {
  it("IPv4 unchanged, IPv6 grouped by /64", () => {
    expect(ipKey("1.2.3.4")).toBe("1.2.3.4");
    expect(ipKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(ipKey("2001:db8:1:2:1:1:1:1"));
    expect(ipKey("2001:db8:1:2::1")).not.toBe(ipKey("2001:db8:1:3::1"));
  });
  it("same block gives the same key however the address is shortened", () => {
    expect(ipKey("2001:db8::1")).toBe(ipKey("2001:0db8:0000:0000:5::1"));
    expect(ipKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipKey("::1")).toBe("0:0:0:0::/64");
    expect(ipKey("2001:DB8:0:7::9", 3)).toBe(ipKey("2001:db8::", 3));
    expect(ipKey("2001:db8:1::", 3)).not.toBe(ipKey("2001:db8:2::", 3));
  });
});

describe("csvCell", () => {
  it("neutralises formulas and quotes", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("\t=1")).toBe("'\t=1");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe("");
    expect(csvCell("plain")).toBe("plain");
  });
});

describe("pending-approval message for the agent", () => {
  const dbWith = (row: unknown, fail = false) => ({
    DB: { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ first: async () => {
      if (fail) throw new Error("D1 down");
      expect(sql).toMatch(/FROM push_subs WHERE user_id = \?/);
      expect(args).toEqual(["user-1"]);
      return row;
    } }) }) },
  }) as unknown as Env;
  it("detects whether the approver has a device with notifications on", async () => {
    expect(await hasPushDevice(dbWith({ x: 1 }), "user-1")).toBe(true);
    expect(await hasPushDevice(dbWith(null), "user-1")).toBe(false);
    expect(await hasPushDevice(dbWith(null, true), "user-1")).toBe(false);
  });
  it("says a notification was sent only when one was", () => {
    const sent = pendingMessage("MyBank", true, "https://otp.example.com");
    expect(sent).toMatch(/A notification was sent/);
    expect(sent).toMatch(/call again in 10 seconds with the same arguments/);
    const none = pendingMessage("MyBank", false, "https://otp.example.com");
    expect(none).not.toMatch(/A notification was sent/);
    expect(none).toMatch(/no device with notifications/);
    expect(none).toContain("open https://otp.example.com");
    expect(none).toMatch(/call again in 10 seconds with the same arguments/);
  });
});

describe("cleanReason", () => {
  it("drops characters nobody can see and keeps the ones real text needs", () => {
    expect(cleanReason("pay\u200b rent\u{e0041}\u200e\u2800")).toBe("pay rent");
    expect(cleanReason("line one\n\u202Eline two")).toBe("line one line two");
    expect(cleanReason("👩\u200d💻 می\u200cخواهم ❤\ufe0f")).toBe("👩\u200d💻 می\u200cخواهم ❤\ufe0f");
    expect(cleanReason("\u200b\u{e0020}")).toBeNull();
  });
});
