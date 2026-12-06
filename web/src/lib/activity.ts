// 紀錄的共用格式化：事件名稱、來源描述、裝置名稱
import { getLocale, intlLocale, tr } from "@/i18n";
import { activityMsgs } from "@/i18n/activity";

export interface ActivityEntry {
  id: number;
  ts: number;
  actor_type: string;
  event: string;
  outcome: string;
  ip: string | null;
  ua: string | null;
  country: string | null;
  city: string | null;
  network: string | null;
  account_issuer?: string | null;
  account_label?: string | null;
  connection_name: string | null;
  connection_kind?: string | null;
  actor_name: string | null;
  detail?: string | null;
}

export function eventText(e: Pick<ActivityEntry, "event" | "outcome">): string {
  const m = tr(activityMsgs);
  if (e.event === "code.issue") return e.outcome === "ok" ? m.issueOk : e.outcome === "pending" ? m.issuePending : m.issueDenied;
  return m.events[e.event] || e.event;
}

/** 誰：人名，或「某人的 AI（連線名稱）」 */
export function whoText(e: ActivityEntry): string {
  const m = tr(activityMsgs);
  if (e.actor_type === "connection") {
    const kind = e.connection_kind === "token" ? m.kindToken : m.kindConnector;
    return m.who(e.actor_name ?? "?", kind, e.connection_name ?? m.deleted);
  }
  return e.actor_name || m.system;
}

const regionCache = new Map<string, Intl.DisplayNames | null>();
function regionNames() {
  const loc = intlLocale(getLocale());
  if (!regionCache.has(loc)) {
    try { regionCache.set(loc, new Intl.DisplayNames([loc], { type: "region" })); } catch { regionCache.set(loc, null); }
  }
  return regionCache.get(loc) ?? null;
}

export function placeText(e: Pick<ActivityEntry, "country" | "city" | "network">): string {
  const country = e.country ? (regionNames()?.of(e.country) ?? e.country) : null;
  return [country, e.city, e.network].filter(Boolean).join(" · ");
}

export function deviceText(ua: string | null): string {
  if (!ua) return tr(activityMsgs).unknown;
  if (/claude|anthropic/i.test(ua)) return "Claude";
  if (/python|httpx|aiohttp|requests/i.test(ua)) return tr(activityMsgs).pythonApp;
  if (/curl\//i.test(ua)) return "curl";
  if (/node|undici|axios/i.test(ua)) return tr(activityMsgs).nodeApp;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Macintosh/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return [os, br].filter(Boolean).join(" · ") || ua.slice(0, 40);
}

export function isCodeEvent(event: string) {
  return event === "code.issue" || event === "code.view" || event === "code.copy";
}
