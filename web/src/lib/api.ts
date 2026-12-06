import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { tr } from "@/i18n";
import { common } from "@/i18n/common";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public params?: Record<string, string | number>) {
    super(message);
  }
}

/** 不會自動跳重新驗證的版本（背景工作用） */
export const apiNoReauth = <T = any>(method: string, path: string, body?: unknown) => raw<T>(method, path, body);

async function raw<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined || method !== "GET" ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : method !== "GET" ? "{}" : undefined,
    credentials: "same-origin",
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || "error", data.message || `HTTP ${res.status}`, data.params);
  return data as T;
}

/** 重新驗證身分（Face ID / Touch ID），成功後 5 分鐘內敏感動作不用再問 */
export async function reauth(): Promise<void> {
  const { challengeId, options } = await raw<{ challengeId: string; options: any }>("POST", "/auth/sudo/options");
  const response = await startAuthentication({ optionsJSON: options });
  await raw("POST", "/auth/sudo/verify", { challengeId, response });
}

/** API 呼叫；遇到「需要重新驗證」會自動跳 Face ID 再重試一次 */
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  try {
    return await raw<T>(method, path, body);
  } catch (e) {
    if (e instanceof ApiError && e.code === "reauth_required") {
      await reauth();
      return raw<T>(method, path, body);
    }
    throw e;
  }
}

export async function loginWithPasskey() {
  const { challengeId, options } = await raw<{ challengeId: string; options: any }>("POST", "/auth/login/options");
  const response = await startAuthentication({ optionsJSON: options });
  await raw("POST", "/auth/login/verify", { challengeId, response });
}

export async function registerWithInvite(token: string, displayName: string, passkeyName: string) {
  const { challengeId, options } = await raw<{ challengeId: string; options: any }>("POST", "/auth/register/options", { token, display_name: displayName });
  const response = await startRegistration({ optionsJSON: options });
  await raw("POST", "/auth/register/verify", { challengeId, response, passkey_name: passkeyName });
}

export async function addPasskey(passkeyName: string) {
  const { challengeId, options } = await api<{ challengeId: string; options: any }>("POST", "/auth/passkey/options");
  const response = await startRegistration({ optionsJSON: options });
  await api("POST", "/auth/passkey/verify", { challengeId, response, passkey_name: passkeyName });
}

/** 依錯誤代碼取翻譯，沒有就用 fallback（伺服器的英文訊息） */
export function codeMessage(code: string, fallback: string, params?: Record<string, string | number>): string {
  const m = tr(common).errors[code];
  if (typeof m === "function") return m(params ?? {});
  return m ?? fallback;
}

/** 把錯誤轉成目前語言的訊息：伺服器錯誤看 code，找不到翻譯才用伺服器的英文訊息 */
export function errorMessage(e: unknown): string {
  const t = tr(common);
  if (e instanceof ApiError) {
    if (e.code === "internal") return t.serverError({ rid: /([a-z2-7]{10})/.exec(e.message)?.[1] ?? "?" });
    return codeMessage(e.code, e.message, e.params);
  }
  const err = e as Error & { code?: string };
  if (typeof err?.code === "string") return codeMessage(err.code, err.message);
  if (err?.name === "NotAllowedError") return t.passkeyCanceled;
  if (err?.name === "InvalidStateError") return t.passkeyExists;
  return err?.message || t.genericError;
}

/** 依裝置猜一個 Passkey 名稱 */
export function guessDeviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Macintosh/.test(ua)) return navigator.maxTouchPoints > 1 ? "iPad" : "Mac";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  return "Passkey";
}
