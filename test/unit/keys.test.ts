import { describe, expect, it } from "vitest";
import { createHash, createHmac, hkdfSync } from "node:crypto";
import { decodeSecret, deriveBytes, secretCandidates, setupProof } from "../../shared/keys";
// @ts-expect-error 純 JS 腳本，沒有型別
import { decodeSecret as nodeDecode, decryptRow, keyringFromSecrets } from "../../scripts/offline-decrypt.mjs";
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
  it("keeps every form accepted before the UTF-8 fallback at exactly the same bytes", () => {
    // 以前的規則（這次修改前的 decodeSecret），用來確認既有部署推出的金鑰沒變
    const before = (input: string) => {
      const s = input.trim();
      if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0 && s.length >= 64) return Buffer.from(s, "hex");
      const b64 = s.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
      if (!/^[A-Za-z0-9+/]+=*$/.test(b64)) return null;
      const b = Buffer.from(b64, "base64");
      return b.length >= 32 ? b : null;
    };
    const raw = Buffer.from(Array.from({ length: 48 }, (_, i) => (i * 37 + 11) & 255));
    const inputs = [
      raw.toString("hex"), raw.toString("hex").toUpperCase(), raw.toString("base64"), raw.toString("base64url"),
      raw.subarray(0, 32).toString("base64"), raw.subarray(0, 32).toString("base64url"), ` ${ROOT}\n`, `${ROOT.slice(0, 20)} ${ROOT.slice(20)}`,
      "a".repeat(63), "f".repeat(64), "Z".repeat(44) + "==",
    ];
    for (const s of inputs) {
      const old = before(s);
      expect(old, s).not.toBeNull();
      expect(Buffer.from(decodeSecret(s)).equals(old!), s).toBe(true);
      expect(nodeDecode(s).equals(old!), s).toBe(true);
    }
  });
  it("accepts a 43+ character password with symbols as its UTF-8 bytes, same as the Node scripts", () => {
    const pw = "x7#Kp!2v@Lq9$Wm4^Rt8&Zn1*Bc6(Hd3)Fg5-Jk0+Ys";
    expect(pw.length).toBe(43);
    const ours = Buffer.from(decodeSecret(pw));
    expect(ours.equals(Buffer.from(pw, "utf8"))).toBe(true);
    expect(nodeDecode(pw).equals(ours)).toBe(true);
    expect(Buffer.from(decodeSecret(`  ${pw}\n`)).equals(ours)).toBe(true);
    // 43 個字元剛好可以；42 個不行
    expect(Buffer.from(decodeSecret("!".repeat(43))).equals(Buffer.from("!".repeat(43)))).toBe(true);
    expect(() => decodeSecret("!".repeat(42))).toThrow(/too short/);
    expect(() => nodeDecode("!".repeat(42))).toThrow();
    // 用空白隔開的英文單字：當成 base64 太短，就改用 UTF-8
    const phrase = "correct horse battery staple orange piano";
    expect(phrase.length).toBeLessThan(43);
    expect(() => decodeSecret(phrase)).toThrow(/too short/);
    const longer = `${phrase} river`;
    expect(Buffer.from(decodeSecret(longer)).equals(Buffer.from(longer))).toBe(true);
    expect(nodeDecode(longer).equals(Buffer.from(longer))).toBe(true);
  });
  it("Node script and Worker agree on many random inputs", () => {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_=!@#$%^&*() .,é漢";
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let k = 0; k < 2000; k++) {
      const s = Array.from({ length: 30 + rnd(70) }, () => chars[rnd(chars.length)]).join("");
      let ours: Buffer | null = null;
      try { ours = Buffer.from(decodeSecret(s)); } catch { /* 太短 */ }
      let node: Buffer | null = null;
      try { node = nodeDecode(s); } catch { /* 太短 */ }
      expect(ours === null ? null : ours.toString("hex"), s).toBe(node === null ? null : node.toString("hex"));
    }
  });
  it("the offline script derives the same data key from a symbol password as the Worker", async () => {
    const pw = "Tr0ub4dor&3-and-more-symbols!-to-reach-43-chars";
    const old = await encryptSecret(env({ AGENTOTP_SECRET: pw }), "a", "u", "SYM");
    const keys = keyringFromSecrets({ AGENTOTP_SECRET: pw });
    expect(await decryptRow(keys, { id: "a", owner_id: "u", ...old })).toBe("SYM");
  });
  it("pasted setting lines are reduced to the value", () => {
    expect(secretCandidates(`AGENTOTP_SECRET="${ROOT}"`)).toEqual([ROOT]);
    expect(secretCandidates(`export AGENTOTP_SECRET='${ROOT}'\n`)).toEqual([ROOT]);
    expect(secretCandidates(`AGENTOTP_SECRET = ${ROOT}`)).toEqual([ROOT]);
    expect(secretCandidates(`  ${ROOT}  `)).toEqual([ROOT]);
    // 只有值被引號包住：先試去掉引號，再試原樣（Cloudflare 裡存的可能真的含引號）
    expect(secretCandidates(`"${ROOT}"`)).toEqual([ROOT, `"${ROOT}"`]);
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
