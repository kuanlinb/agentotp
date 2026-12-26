import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, hmacKey, parseAnyUri, parseMigration, parseOtpauth, totp, validateParams } from "../../shared/otp";

const ascii = (s: string) => new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>;

// RFC 6238 附錄 B 的官方測試向量（8 位數、30 秒）
const SEEDS = {
  SHA1: ascii("12345678901234567890"),
  SHA256: ascii("12345678901234567890123456789012"),
  SHA512: ascii("1234567890123456789012345678901234567890123456789012345678901234"),
} as const;
const VECTORS: [number, string, string, string][] = [
  [59, "94287082", "46119246", "90693936"],
  [1111111109, "07081804", "68084774", "25091201"],
  [1111111111, "14050471", "67062674", "99943326"],
  [1234567890, "89005924", "91819424", "93441116"],
  [2000000000, "69279037", "90698825", "38618901"],
  [20000000000, "65353130", "77737706", "47863826"],
];

describe("totp (RFC 6238)", () => {
  for (const [t, sha1, sha256, sha512] of VECTORS) {
    it(`t=${t}`, async () => {
      const p = { digits: 8, period: 30 };
      expect(await totp(SEEDS.SHA1, { ...p, algorithm: "SHA1" }, t * 1000)).toBe(sha1);
      expect(await totp(SEEDS.SHA256, { ...p, algorithm: "SHA256" }, t * 1000)).toBe(sha256);
      expect(await totp(SEEDS.SHA512, { ...p, algorithm: "SHA512" }, t * 1000)).toBe(sha512);
    });
  }

  it("6 digits keeps leading zeros", async () => {
    // RFC 向量 07081804 的後 6 位
    expect(await totp(SEEDS.SHA1, { algorithm: "SHA1", digits: 6, period: 30 }, 1111111109 * 1000)).toBe("081804");
  });
});

describe("base32", () => {
  it("round-trips arbitrary bytes", () => {
    const bytes = new Uint8Array(Array.from({ length: 20 }, (_, i) => (i * 37) & 255));
    expect([...base32Decode(base32Encode(bytes))]).toEqual([...bytes]);
  });
  it("ignores spaces, dashes, padding and case", () => {
    expect(base32Encode(base32Decode("jbsw y3dp-ehpk 3pxp===="))).toBe("JBSWY3DPEHPK3PXP");
  });
  it("rejects invalid characters, too short and too long", () => {
    expect(() => base32Decode("JBSW1!")).toThrow();
    expect(() => base32Decode("JBSWY3DP")).toThrow(/too short/);
    expect(() => base32Decode("A".repeat(200))).toThrow(/too long/);
  });
});

describe("parseOtpauth", () => {
  it("issuer from label and parameter", () => {
    const p = parseOtpauth("otpauth://totp/GitHub:me%40x.dev?secret=JBSWY3DPEHPK3PXP&issuer=GitHub");
    expect(p).toMatchObject({ issuer: "GitHub", label: "me@x.dev", algorithm: "SHA1", digits: 6, period: 30 });
  });
  it("issuer parameter wins over label prefix", () => {
    expect(parseOtpauth("otpauth://totp/Old:me?secret=JBSWY3DPEHPK3PXP&issuer=New").issuer).toBe("New");
    expect(parseOtpauth("otpauth://totp/AWS%3A%20prod:me?secret=JBSWY3DPEHPK3PXP&issuer=AWS%3A%20prod")).toMatchObject({ issuer: "AWS: prod", label: "me" });
  });
  it("label without issuer", () => {
    expect(parseOtpauth("otpauth://totp/justme?secret=JBSWY3DPEHPK3PXP")).toMatchObject({ issuer: "", label: "justme" });
  });
  it("custom algorithm, digits, period", () => {
    expect(parseOtpauth("otpauth://totp/X:y?secret=JBSWY3DPEHPK3PXP&algorithm=sha512&digits=8&period=60"))
      .toMatchObject({ algorithm: "SHA512", digits: 8, period: 60 });
  });
  it("rejects HOTP, bad digits, bad period, non-otpauth", () => {
    expect(() => parseOtpauth("otpauth://hotp/X:y?secret=JBSWY3DPEHPK3PXP&counter=1")).toThrow(/HOTP/);
    expect(() => parseOtpauth("otpauth://totp/X:y?secret=JBSWY3DPEHPK3PXP&digits=5")).toThrow();
    expect(() => parseOtpauth("otpauth://totp/X:y?secret=JBSWY3DPEHPK3PXP&period=30.5")).toThrow();
    expect(() => parseOtpauth("https://example.com")).toThrow();
  });
});

// ---- Google Authenticator 匯出（protobuf）----
function varint(n: number) {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n = Math.floor(n / 128);
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}
function field(num: number, wt: number, val: number | Uint8Array) {
  const key = varint(num * 8 + wt);
  return typeof val === "number" ? [...key, ...varint(val)] : [...key, ...varint(val.length), ...val];
}
function migrationUri(entries: { secret: Uint8Array; name: string; issuer: string; algo: number; digits: number; type: number }[]) {
  const bytes: number[] = [];
  for (const e of entries) {
    const p = [...field(1, 2, e.secret), ...field(2, 2, ascii(e.name)), ...field(3, 2, ascii(e.issuer)),
      ...field(4, 0, e.algo), ...field(5, 0, e.digits), ...field(6, 0, e.type)];
    bytes.push(...field(1, 2, new Uint8Array(p)));
  }
  bytes.push(...field(2, 0, 1));
  const b64 = btoa(String.fromCharCode(...bytes));
  return `otpauth-migration://offline?data=${encodeURIComponent(b64)}`;
}

describe("Google Authenticator migration", () => {
  const s1 = new Uint8Array(Array.from({ length: 20 }, (_, i) => i + 1));
  const s2 = new Uint8Array(Array.from({ length: 32 }, (_, i) => 200 - i));
  it("parses TOTP entries, strips issuer prefix, maps algorithm/digits, skips HOTP", () => {
    const uri = migrationUri([
      { secret: s1, name: "GitHub:me@x.dev", issuer: "GitHub", algo: 1, digits: 1, type: 2 },
      { secret: s2, name: "bank", issuer: "Bank", algo: 2, digits: 2, type: 2 },
      { secret: s1, name: "old-hotp", issuer: "Old", algo: 1, digits: 1, type: 1 },
    ]);
    const r = parseMigration(uri);
    expect(r.skipped).toEqual(["old-hotp"]);
    expect(r.accounts).toHaveLength(2);
    expect(r.accounts[0]).toMatchObject({ issuer: "GitHub", label: "me@x.dev", algorithm: "SHA1", digits: 6, secret: base32Encode(s1) });
    expect(r.accounts[1]).toMatchObject({ issuer: "Bank", label: "bank", algorithm: "SHA256", digits: 8, secret: base32Encode(s2) });
  });
  it("survives '+' in base64 that was not percent-encoded", () => {
    const uri = migrationUri([{ secret: s2, name: "x", issuer: "Y", algo: 1, digits: 1, type: 2 }]);
    const raw = uri.replace(/%2B/g, "+").replace(/%2F/g, "/").replace(/%3D/g, "=");
    expect(parseMigration(raw).accounts[0].secret).toBe(base32Encode(s2));
  });
  it("parseAnyUri dispatches", () => {
    expect(parseAnyUri("otpauth://totp/A:b?secret=JBSWY3DPEHPK3PXP").accounts).toHaveLength(1);
  });
});

describe("algorithm names", () => {
  const base = { issuer: "X", label: "", secret: "JBSWY3DPEHPK3PXP", digits: 6, period: 30 };
  it("rejects names inherited from Object.prototype", async () => {
    for (const algorithm of ["constructor", "toString", "__proto__", "hasOwnProperty", "sha1"]) {
      expect(() => validateParams({ ...base, algorithm } as any)).toThrow(/Unsupported algorithm/);
      await expect(hmacKey(SEEDS.SHA1, algorithm as any)).rejects.toThrow(/Unsupported algorithm/);
    }
    expect(validateParams({ ...base, algorithm: "SHA256" }).algorithm).toBe("SHA256");
  });
});
