// OAuth 授權要求存在加密 cookie 裡，不寫 D1：/authorize 不用登入就能打，每次都寫 D1 會被拿來耗盡每日寫入額度。
// cookie 只在發起授權的瀏覽器上，連結轉傳給別人也沒用。
import type { Env } from "../env";
import { b64url, enc, dec, randomBytes } from "./util";
import { keyring } from "./keys";

const AAD = enc.encode("authbox/oauth-consent/v1");
const TTL = 900;
export const consentCookie = (id: string) => `__Host-abx_oauth_${id}`;

let cached: { from: Uint8Array; key: Promise<CryptoKey> } | null = null;

async function key(env: Env): Promise<CryptoKey> {
  const base = (await keyring(env)).loginKey;
  if (cached?.from !== base) {
    const raw = crypto.subtle.digest("SHA-256", new Uint8Array([...AAD, ...base]));
    cached = { from: base, key: raw.then((r) => crypto.subtle.importKey("raw", r, "AES-GCM", false, ["encrypt", "decrypt"])) };
  }
  return cached.key;
}

function unb64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

/** 回傳 cookie 值（iv + 密文）；id 綁進 AAD，cookie 不能改名搬到別的授權要求 */
export async function sealConsent(env: Env, id: string, data: unknown): Promise<string> {
  const iv = randomBytes(12);
  const body = enc.encode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + TTL, data }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(id) }, await key(env), body));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return b64url(out);
}

export async function openConsent<T>(env: Env, id: string, value: string): Promise<T | "expired" | null> {
  try {
    const raw = unb64url(value);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: enc.encode(id) }, await key(env), raw.slice(12));
    const { exp, data } = JSON.parse(dec.decode(pt));
    return exp < Date.now() / 1000 ? "expired" : (data as T);
  } catch {
    return null;
  }
}

export const consentTtl = TTL;
