import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BackupError, decryptBackup, encryptBackup, toMigrationUris, toOtpauth } from "../../shared/backup";
import { parseMigration, parseOtpauth, type OtpParams } from "../../shared/otp";
import { encryptSecret } from "../../worker/lib/crypto";
// @ts-expect-error 純 JS 腳本，沒有型別
import { decryptRow, decryptUserBackup, keyringFromSecrets } from "../../scripts/offline-decrypt.mjs";
import type { Env } from "../../worker/env";

const A: OtpParams[] = [
  { issuer: "GitHub", label: "alice", secret: "JBSWY3DPEHPK3PXP", algorithm: "SHA1", digits: 6, period: 30 },
  { issuer: "銀行", label: "", secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", algorithm: "SHA256", digits: 8, period: 30 },
  { issuer: "Exotic", label: "x", secret: "JBSWY3DPEHPK3PXPJBSWY3DP", algorithm: "SHA512", digits: 7, period: 60 },
];
const FAST = 100_000; // 測試用較少的次數；正式是 600k

describe("encrypted backup", () => {
  it("round-trips", async () => {
    const f = await encryptBackup(A, "correct horse battery", FAST);
    expect(f.count).toBe(3);
    expect(JSON.stringify(f)).not.toContain("JBSWY3DP");
    expect(await decryptBackup(f, "correct horse battery")).toEqual(A);
  });
  it("wrong passphrase and tampering are rejected", async () => {
    const f = await encryptBackup(A, "pass-one-two", FAST);
    await expect(decryptBackup(f, "pass-one-tw0")).rejects.toMatchObject({ code: "wrong_passphrase" });
    const bad = { ...f, data: f.data.slice(0, -4) + (f.data.endsWith("AAAA") ? "BBBB" : "AAAA") };
    await expect(decryptBackup(bad, "pass-one-two")).rejects.toBeInstanceOf(BackupError);
    await expect(decryptBackup({ format: "x" }, "a")).rejects.toMatchObject({ code: "bad_backup" });
  });
  it("offline script decrypts what the browser made", async () => {
    const f = await encryptBackup(A, "offline ok", FAST);
    expect(await decryptUserBackup(f, "offline ok")).toEqual(A);
  });
  it("offline script refuses out-of-range key settings", async () => {
    const f = await encryptBackup(A, "bounds", FAST);
    await expect(decryptUserBackup({ ...f, kdf: { ...f.kdf, iterations: 2_000_000_000 } }, "bounds")).rejects.toThrow(/iterations/);
    await expect(decryptUserBackup({ ...f, kdf: { ...f.kdf, iterations: 1000 } }, "bounds")).rejects.toThrow(/iterations/);
    await expect(decryptUserBackup({ ...f, kdf: { ...f.kdf, name: "scrypt" } }, "bounds")).rejects.toThrow(/iterations/);
  });
  it("fixture from v1 still decrypts (format must stay stable)", async () => {
    const f = JSON.parse(readFileSync("test/fixtures/backup-v1.json", "utf8"));
    const want = [{ issuer: "Fixture", label: "me", secret: "JBSWY3DPEHPK3PXP", algorithm: "SHA1", digits: 6, period: 30 }];
    expect(await decryptBackup(f, "fixture passphrase")).toEqual(want);
    expect(await decryptUserBackup(f, "fixture passphrase")).toEqual(want);
  });
});

describe("export formats", () => {
  // 帳號名稱空白時，解析器會用服務名稱補上（和 Google Authenticator 的行為一樣）
  const named = (a: OtpParams) => ({ ...a, label: a.label || a.issuer });
  it("otpauth round-trips through the parser", () => {
    for (const a of A) expect(parseOtpauth(toOtpauth(a))).toEqual(named(a));
  });
  it("Google Authenticator export round-trips and skips unsupported accounts", () => {
    const uris = toMigrationUris(A);
    expect(uris).toHaveLength(1);
    const back = parseMigration(uris[0]);
    expect(back.accounts.map((a) => [a.issuer, a.label, a.secret, a.algorithm, a.digits])).toEqual([
      ["GitHub", "alice", "JBSWY3DPEHPK3PXP", "SHA1", 6],
      ["銀行", "銀行", "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", "SHA256", 8],
    ]);
  });
  it("splits into several QR codes", () => {
    const many = Array.from({ length: 23 }, (_, i) => ({ ...A[0], label: `u${i}` }));
    const uris = toMigrationUris(many);
    expect(uris).toHaveLength(3);
    expect(uris.flatMap((u) => parseMigration(u).accounts)).toHaveLength(23);
  });
});

describe("offline database decrypt", () => {
  const ROOT = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("base64url");
  const LEGACY = JSON.stringify({ "1": Buffer.from(Array.from({ length: 32 }, (_, i) => 255 - i)).toString("base64") });
  it("decrypts rows made with the root secret and with legacy keys", async () => {
    const neu = await encryptSecret({ AUTHBOX_SECRET: ROOT } as Env, "a1", "u1", "JBSWY3DPEHPK3PXP");
    const old = await encryptSecret({ ENC_KEYS: LEGACY, ENC_KEY_CURRENT: "1" } as Env, "a2", "u1", "GEZDGNBVGY3TQOJQ");
    const keys = keyringFromSecrets({ AUTHBOX_SECRET: ROOT, ENC_KEYS: LEGACY });
    expect(await decryptRow(keys, { id: "a1", owner_id: "u1", ...neu })).toBe("JBSWY3DPEHPK3PXP");
    expect(await decryptRow(keys, { id: "a2", owner_id: "u1", ...old })).toBe("GEZDGNBVGY3TQOJQ");
    await expect(decryptRow(keyringFromSecrets({ AUTHBOX_SECRET: ROOT }), { id: "a2", owner_id: "u1", ...old })).rejects.toThrow();
  });
});
