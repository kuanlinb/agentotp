export const enc = new TextEncoder();
export const dec = new TextDecoder();

export const now = () => Math.floor(Date.now() / 1000);

export function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function unb64(str: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
}

export function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** 隨機 id（小寫英數，base32 字母表），預設 16 字元 = 80 bits */
export function randomId(len = 16): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const bytes = randomBytes(len);
  let s = "";
  for (const b of bytes) s += alphabet[b & 31];
  return s;
}

export async function sha256hex(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text))));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 給使用者看的錯誤；status 與訊息會原樣回傳，其他例外一律只回 request_id */
/** 錯誤訊息一律英文；網頁依 code（和 params）顯示翻譯過的文字 */
export class HttpError extends Error {
  constructor(public status: number, message: string, public code = "error", public params?: Record<string, string | number>) {
    super(message);
  }
}

export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") || "unknown";
}

export function userAgent(req: Request): string {
  return (req.headers.get("user-agent") || "").slice(0, 300);
}

export interface ReqMeta {
  ip: string;
  ua: string;
  country: string | null;
  city: string | null;
  network: string | null;
}

/** 請求的來源資訊，寫進稽核紀錄（國家／城市／網路業者來自 Cloudflare） */
export function reqMeta(req: Request): ReqMeta {
  const cf = ((req as unknown as { cf?: Record<string, unknown> }).cf || {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 80) : null);
  return { ip: clientIp(req), ua: userAgent(req), country: str(cf.country), city: str(cf.city), network: str(cf.asOrganization) };
}
