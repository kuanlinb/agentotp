// 根金鑰（AGENTOTP_SECRET）與用 HKDF 推導出的各用途金鑰。Worker 和瀏覽器（/setup、/recover）共用。

const SALT = new TextEncoder().encode("authbox/v1");

export type KeyPurpose = "data-key" | "login-hmac" | "setup-proof" | "cookie";

/** 接受 hex（64 個字元以上）或 base64 / base64url；至少 32 bytes */
export function decodeSecret(input: string): Uint8Array<ArrayBuffer> {
  const s = input.trim();
  let bytes: Uint8Array<ArrayBuffer>;
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0 && s.length >= 64) {
    bytes = new Uint8Array(s.match(/../g)!.map((h) => parseInt(h, 16)));
  } else {
    let b64 = s.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/]+=*$/.test(b64)) throw Object.assign(new Error("Root secret must be base64 or hex"), { code: "root_secret_format" });
    // 密碼管理器產生的英數密碼長度不一定是 base64 的合法長度：多出的最後一個字元不成一個 byte，
    // 和 Node 的 Buffer.from(s, "base64")（腳本用的）一樣直接忽略，兩邊才會推出同一把金鑰
    b64 = b64.replace(/=+$/, "");
    if (b64.length % 4 === 1) b64 = b64.slice(0, -1);
    bytes = Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
  }
  if (bytes.length < 32) throw Object.assign(new Error("Root secret is too short (at least 32 bytes)"), { code: "root_secret_short" });
  return bytes;
}

/** HKDF-SHA256 推導出 32 bytes */
export async function deriveBytes(secret: Uint8Array<ArrayBuffer>, purpose: KeyPurpose): Promise<Uint8Array<ArrayBuffer>> {
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: SALT, info: new TextEncoder().encode(purpose) }, base, 256);
  return new Uint8Array(bits);
}

async function hmacKey(raw: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export function b64url(b: ArrayBuffer | Uint8Array): string {
  let s = "";
  for (const x of new Uint8Array(b)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 證明「手上有根金鑰」：HMAC(HKDF(secret, setup-proof), nonce)。瀏覽器算，根金鑰不會送到伺服器 */
export async function setupProof(secret: string, nonce: string): Promise<string> {
  const key = await hmacKey(await deriveBytes(decodeSecret(secret), "setup-proof"));
  return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(nonce)));
}

/** 產生新的根金鑰（32 bytes，base64url） */
export function newSecret(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}
