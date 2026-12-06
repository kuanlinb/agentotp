import { api, apiNoReauth, ApiError } from "./api";
import { tr } from "@/i18n";
import { pushMsgs } from "@/i18n/push";

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** iOS 只有「加入主畫面」之後的 App 才能收推播 */
export const isStandalone = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;

export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

function urlB64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export async function enablePush(): Promise<void> {
  if (!pushSupported()) throw new Error(isIOS() ? tr(pushMsgs).iosNeedsHome : tr(pushMsgs).unsupported);
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error(tr(pushMsgs).denied);
  const { key } = await api<{ key: string | null }>("GET", "/app-api/push/key");
  if (!key) throw new Error(tr(pushMsgs).notConfigured);
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToBytes(key) }));
  await api("POST", "/app-api/push/subscribe", { subscription: sub.toJSON() });
}

/** 已允許通知時，每天重新上傳一次訂閱，避免伺服器上的訂閱過期或被清掉 */
export async function refreshPushSubscription(): Promise<void> {
  if (!pushSupported() || Notification.permission !== "granted") return;
  const stamp = (() => { try { return Number(localStorage.getItem("push-refreshed") || 0); } catch { return 0; } })();
  if (Date.now() - stamp < 86400_000) return;
  const sub = await currentSubscription();
  if (!sub) return;
  try {
    // 這台被擠掉、又已經有 5 台時要重新驗證：背景更新不跳 Face ID，等使用者到設定頁自己開
    await apiNoReauth("POST", "/app-api/push/subscribe", { subscription: sub.toJSON() });
  } catch (e) {
    if (e instanceof ApiError && e.code === "reauth_required") return;
    throw e;
  }
  try { localStorage.setItem("push-refreshed", String(Date.now())); } catch { /* ignore */ }
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api("POST", "/app-api/push/unsubscribe", { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
