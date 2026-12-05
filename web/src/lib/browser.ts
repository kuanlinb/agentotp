import { tr } from "@/i18n";
import { browserMsgs } from "@/i18n/browser";

/** LINE、Facebook、Instagram、Claude 等 App 內建的瀏覽器常常不支援 Passkey */
export function inAppBrowser(): string | null {
  const ua = navigator.userAgent;
  if (/Line\//i.test(ua)) return "LINE";
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return "Facebook";
  if (/Instagram/i.test(ua)) return "Instagram";
  if (/MicroMessenger/i.test(ua)) return tr(browserMsgs).wechat;
  if (/; wv\)|WebView/i.test(ua)) return "App";
  return null;
}

/** 依裝置說明用什麼解鎖 Passkey */
export function unlockMethod(): { label: string; hint: string | null } {
  const ua = navigator.userAgent;
  const m = tr(browserMsgs);
  if (/iPhone|iPad|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1)) return { label: m.faceId, hint: null };
  if (/Macintosh/.test(ua)) return { label: m.touchId, hint: m.touchIdHint };
  if (/Windows/.test(ua)) return { label: m.windows, hint: m.windowsHint };
  if (/Android/.test(ua)) return { label: m.android, hint: null };
  return { label: m.other, hint: m.otherHint };
}

export const passkeySupported = () => typeof window.PublicKeyCredential === "function";
