import { describe, expect, it } from "vitest";
import { createHash, createHmac, hkdfSync } from "node:crypto";
import { decodeSecret, deriveBytes, setupProof } from "../../shared/keys";
import { keyring } from "../../worker/lib/keys";
import { decryptSecret, encryptSecret } from "../../worker/lib/crypto";
import type { Env } from "../../worker/env";

const ROOT = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64url");
const ROOT2 = Buffer.from(Array.from({ length: 32 }, (_, i) => 255 - i)).toString("base64url");
const legacyKey = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 1) & 255)).toString("base64");
const LEGACY = JSON.stringify({ "1": legacyKey });
const env = (o: Partial<Env>) => o as Env;

describe("root secret", () => {
  it("HKDF matches Node's hkdfSync", async () => {
    for (const purpose of ["data-key", "login-hmac", "setup-proof"] as const) {
      const ours = Buffer.from(await deriveBytes(decodeSecret(ROOT), purpose));
      const node = Buffer.from(hkdfSync("sha256", Buffer.from(ROOT, "base64url"), "authbox/v1", purpose, 32));
      expect(ours.equals(node)).toBe(true);
    }
  });
  it("accepts hex, base64 and base64url; rejects short or garbage", () => {
    const raw = Buffer.from(ROOT, "base64url");
    expect(Buffer.from(decodeSecret(raw.toString("hex"))).equals(raw)).toBe(true);
    expect(Buffer.from(decodeSecret(raw.toString("base64"))).equals(raw)).toBe(true);
    expect(Buffer.from(decodeSecret(` ${ROOT}\n`)).equals(raw)).toBe(true);
    expect(() => decodeSecret("abcd")).toThrow();
    expect(() => decodeSecret("not a key!!")).toThrow();
  });
  it("accepts a password-manager password of 43+ letters and digits, same bytes as the Node scripts", () => {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for (const n of [43, 44, 45, 46, 47, 48, 49, 60, 61, 100]) {
      for (let k = 0; k < 20; k++) {
        const pw = Array.from({ length: n }, (_, i) => A[(i * 7 + k * 13 + n) % 62]).join("");
        const ours = Buffer.from(decodeSecret(pw));
        expect(ours.length).toBeGreaterThanOrEqual(32);
        // scripts/offline-decrypt.mjs decodes with Buffer.from(s, "base64")
        expect(ours.equals(Buffer.from(pw, "base64"))).toBe(true);
      }
    }
    expect(() => decodeSecret("A".repeat(42))).toThrow(/too short/);
  });
  it("setup proof is HMAC of the nonce with the derived key", async () => {
    const key = Buffer.from(hkdfSync("sha256", Buffer.from(ROOT, "base64url"), "authbox/v1", "setup-proof", 32));
    expect(await setupProof(ROOT, "n.1.s")).toBe(createHmac("sha256", key).update("n.1.s").digest("base64url"));
  });
});

describe("keyring", () => {
  it("legacy deployment keeps version 1 and the old login key", async () => {
    const r = await keyring(env({ ENC_KEYS: LEGACY, ENC_KEY_CURRENT: "1" }));
    expect(r.current).toBe("1");
    expect(r.setupKey).toBeNull();
    const old = createHash("sha256").update(`authbox-login-challenge|${LEGACY}`).digest();
    expect(Buffer.from(r.loginKey).equals(old)).toBe(true);
  });
  it("new deployment encrypts with the derived key", async () => {
    const e = env({ AUTHBOX_SECRET: ROOT });
    const r = await keyring(e);
    expect(r.current).toMatch(/^s[0-9a-f]{8}$/);
    const ct = await encryptSecret(e, "a", "u", "SECRET");
    expect(ct.key_version).toBe(r.current);
    expect(await decryptSecret(e, { id: "a", owner_id: "u", ...ct })).toBe("SECRET");
  });
  it("adding a root secret to a legacy deployment keeps old data and the current version", async () => {
    const legacy = env({ ENC_KEYS: LEGACY, ENC_KEY_CURRENT: "1" });
    const old = await encryptSecret(legacy, "a", "u", "OLD");
    const mixed = env({ ENC_KEYS: LEGACY, ENC_KEY_CURRENT: "1", AUTHBOX_SECRET: ROOT });
    expect((await keyring(mixed)).current).toBe("1");
    expect(await decryptSecret(mixed, { id: "a", owner_id: "u", ...old })).toBe("OLD");
    // 拿掉 ENC_KEY_CURRENT 後改用新金鑰，舊資料照樣解得開
    const switched = env({ ENC_KEYS: LEGACY, AUTHBOX_SECRET: ROOT });
    expect((await encryptSecret(switched, "b", "u", "NEW")).key_version).toMatch(/^s/);
    expect(await decryptSecret(switched, { id: "a", owner_id: "u", ...old })).toBe("OLD");
  });
  it("rotating the root secret: PREVIOUS still decrypts, new data uses the new key", async () => {
    const before = env({ AUTHBOX_SECRET: ROOT });
    const old = await encryptSecret(before, "a", "u", "OLD");
    const during = env({ AUTHBOX_SECRET: ROOT2, AUTHBOX_SECRET_PREVIOUS: ROOT });
    expect(await decryptSecret(during, { id: "a", owner_id: "u", ...old })).toBe("OLD");
    const fresh = await encryptSecret(during, "b", "u", "NEW");
    expect(fresh.key_version).not.toBe(old.key_version);
    // 沒有 PREVIOUS 就解不開舊資料
    await expect(decryptSecret(env({ AUTHBOX_SECRET: ROOT2 }), { id: "a", owner_id: "u", ...old })).rejects.toThrow();
  });
  it("AGENTOTP_SECRET is the same root as the old AUTHBOX_SECRET name", async () => {
    const old = await encryptSecret(env({ AUTHBOX_SECRET: ROOT }), "a", "u", "OLD");
    const renamed = env({ AGENTOTP_SECRET: ROOT });
    expect((await keyring(renamed)).current).toBe(old.key_version);
    expect(await decryptSecret(renamed, { id: "a", owner_id: "u", ...old })).toBe("OLD");
  });
  it("a new AGENTOTP_SECRET next to an old AUTHBOX_SECRET keeps the old data readable", async () => {
    const old = await encryptSecret(env({ AUTHBOX_SECRET: ROOT }), "a", "u", "OLD");
    const both = env({ AUTHBOX_SECRET: ROOT, AGENTOTP_SECRET: ROOT2 });
    expect(await decryptSecret(both, { id: "a", owner_id: "u", ...old })).toBe("OLD");
    const fresh = await encryptSecret(both, "b", "u", "NEW");
    expect(fresh.key_version).toBe((await keyring(env({ AGENTOTP_SECRET: ROOT2 }))).current);
  });
  it("no keys at all is a clear error", async () => {
    await expect(encryptSecret(env({}), "a", "u", "S")).rejects.toThrow(/AGENTOTP_SECRET/);
  });
});
