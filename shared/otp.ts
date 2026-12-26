// TOTP 與 otpauth / Google Authenticator 匯出格式解析。Worker 和網頁共用。

/** 解析錯誤：message 是英文，code 給介面翻譯 */
export class OtpError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export type Algorithm = "SHA1" | "SHA256" | "SHA512";

export interface OtpParams {
  issuer: string;
  label: string;
  secret: string; // base32，大寫、無空白
  algorithm: Algorithm;
  digits: number;
  period: number;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const HASHES: Record<Algorithm, string> = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" };

export function normalizeSecret(s: string): string {
  return s.toUpperCase().replace(/[\s=-]/g, "");
}

export function base32Decode(input: string): Uint8Array<ArrayBuffer> {
  const clean = normalizeSecret(input);
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new OtpError("bad_secret", "Secret is not valid base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (out.length < 10) throw new OtpError("secret_too_short", "Secret is too short (at least 80 bits)");
  if (out.length > 80) throw new OtpError("secret_too_long", "Secret is too long (at most 128 characters)");
  return new Uint8Array(out);
}

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** 只認自己的三個鍵：一般物件查表時，"constructor"、"toString" 之類的名稱也會查到東西 */
export const isAlgorithm = (a: unknown): a is Algorithm => typeof a === "string" && Object.prototype.hasOwnProperty.call(HASHES, a);

/** 先匯入一次 HMAC 金鑰，同一個帳號算目前和下一組碼時共用（省 CPU） */
export async function hmacKey(secret: Uint8Array<ArrayBuffer>, algorithm: Algorithm): Promise<CryptoKey> {
  if (!isAlgorithm(algorithm)) throw new OtpError("bad_algorithm", `Unsupported algorithm ${algorithm}`);
  return crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: HASHES[algorithm] }, false, ["sign"]);
}

export async function totp(
  secret: Uint8Array<ArrayBuffer> | CryptoKey,
  p: { algorithm: Algorithm; digits: number; period: number },
  atMs = Date.now(),
): Promise<string> {
  const counter = Math.floor(atMs / 1000 / p.period);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const key = secret instanceof Uint8Array ? await hmacKey(secret, p.algorithm) : secret;
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** p.digits).padStart(p.digits, "0");
}

export function validateParams(p: OtpParams): OtpParams {
  base32Decode(p.secret);
  if (!isAlgorithm(p.algorithm)) throw new OtpError("bad_algorithm", `Unsupported algorithm ${p.algorithm}`);
  if (![6, 7, 8].includes(p.digits)) throw new OtpError("bad_digits", "Digits must be 6, 7 or 8");
  if (!Number.isInteger(p.period) || p.period < 10 || p.period > 300) throw new OtpError("bad_period", "Period must be a whole number of seconds from 10 to 300");
  if (!p.issuer.trim() && !p.label.trim()) throw new OtpError("missing_name", "A service name or account name is required");
  return { ...p, issuer: p.issuer.trim().slice(0, 100), label: p.label.trim().slice(0, 200), secret: normalizeSecret(p.secret) };
}

export function parseOtpauth(uri: string): OtpParams {
  let u: URL;
  try {
    u = new URL(uri.trim());
  } catch {
    throw new OtpError("invalid_uri", "Not a valid otpauth:// URL");
  }
  if (u.protocol !== "otpauth:") throw new OtpError("invalid_uri", "The URL must start with otpauth://");
  if (u.hostname.toLowerCase() !== "totp") throw new OtpError("unsupported_type", "Only TOTP (time-based codes) is supported, not HOTP");
  const label = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
  const q = u.searchParams;
  let issuer = q.get("issuer") || "";
  let account = label;
  const colon = issuer && label.startsWith(`${issuer}:`) ? issuer.length : label.indexOf(":"); // 服務名稱本身可能有冒號
  if (colon >= 0) {
    issuer = issuer || label.slice(0, colon).trim();
    account = label.slice(colon + 1).trim();
  }
  return validateParams({
    issuer,
    label: account,
    secret: q.get("secret") || "",
    algorithm: (q.get("algorithm") || "SHA1").toUpperCase() as Algorithm,
    digits: Number(q.get("digits") || 6),
    period: Number(q.get("period") || 30),
  });
}

// ---- Google Authenticator 匯出（otpauth-migration://offline?data=...）----

function varint(buf: Uint8Array, i: number): [number, number] {
  let shift = 0, val = 0;
  for (;;) {
    const b = buf[i++];
    if (b === undefined) throw new OtpError("bad_migration", "The export data is incomplete");
    val += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) return [val, i];
    shift += 7;
  }
}

function* fields(buf: Uint8Array): Generator<[number, number | Uint8Array]> {
  let i = 0;
  while (i < buf.length) {
    let key: number;
    [key, i] = varint(buf, i);
    const num = Math.floor(key / 8), wt = key & 7;
    if (wt === 0) {
      let v: number;
      [v, i] = varint(buf, i);
      yield [num, v];
    } else if (wt === 2) {
      let n: number;
      [n, i] = varint(buf, i);
      yield [num, buf.slice(i, i + n)];
      i += n;
    } else if (wt === 5) {
      i += 4;
    } else if (wt === 1) {
      i += 8;
    } else throw new OtpError("bad_migration", "The export data could not be read");
  }
}

export interface MigrationResult {
  accounts: OtpParams[];
  skipped: string[];
}

export function parseMigration(uri: string): MigrationResult {
  const u = new URL(uri.trim());
  if (u.protocol !== "otpauth-migration:") throw new OtpError("bad_migration", "Not a Google Authenticator export URL");
  // 不用 searchParams：它會把 + 變空白，弄壞 base64
  const m = u.search.match(/[?&]data=([^&]+)/);
  if (!m) throw new OtpError("bad_migration", "The export URL has no data");
  const b64 = decodeURIComponent(m[1]).replace(/-/g, "+").replace(/_/g, "/").replace(/ /g, "+");
  const raw = Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
  const algos: Record<number, Algorithm> = { 0: "SHA1", 1: "SHA1", 2: "SHA256", 3: "SHA512" };
  const td = new TextDecoder();
  const out: OtpParams[] = [];
  const skipped: string[] = [];
  for (const [num, val] of fields(raw)) {
    if (num !== 1 || !(val instanceof Uint8Array)) continue;
    let secret: Uint8Array = new Uint8Array(), name = "", issuer = "", algo = 1, digits = 1, type = 2;
    for (const [n, v] of fields(val)) {
      if (n === 1 && v instanceof Uint8Array) secret = v;
      else if (n === 2 && v instanceof Uint8Array) name = td.decode(v);
      else if (n === 3 && v instanceof Uint8Array) issuer = td.decode(v);
      else if (n === 4 && typeof v === "number") algo = v;
      else if (n === 5 && typeof v === "number") digits = v;
      else if (n === 6 && typeof v === "number") type = v;
    }
    const display = name || issuer || "Unnamed";
    if (type === 1 || algo === 4 || !algos[algo]) {
      skipped.push(display);
      continue;
    }
    let label = name;
    if (issuer && label.startsWith(issuer + ":")) label = label.slice(issuer.length + 1).trim();
    try {
      out.push(validateParams({
        issuer, label, secret: base32Encode(secret), algorithm: algos[algo], digits: digits === 2 ? 8 : 6, period: 30,
      }));
    } catch {
      skipped.push(display);
    }
  }
  return { accounts: out, skipped };
}

/** 任何輸入（otpauth、migration）→ 帳號清單 */
export function parseAnyUri(text: string): MigrationResult {
  const t = text.trim();
  if (t.startsWith("otpauth-migration://")) return parseMigration(t);
  return { accounts: [parseOtpauth(t)], skipped: [] };
}
