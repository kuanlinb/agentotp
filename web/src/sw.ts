/// <reference lib="webworker" />
// Service worker：推播通知、點通知開對的頁面、App 外框離線可開（資料一律走網路，不快取）
declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: { url: string; revision: string | null }[] };

const MANIFEST = self.__WB_MANIFEST; // the bundler allows referencing this only once
const PRECACHE = MANIFEST.map((e) => (e.url === "index.html" || e.url === "/index.html" ? "/" : e.url));
// 快取名稱跟著內容變，新版上線後舊檔案會被清掉
const CACHE = "agentotp-shell-" + MANIFEST.map((e) => e.revision ?? e.url).join("|").split("").reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7).toString(36);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE.map((u) => (u.startsWith("/") ? u : `/${u}`)))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

const NEVER_CACHE = /^\/(app-api|auth|api|mcp|oauth|authorize|test|\.well-known)/;

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || NEVER_CACHE.test(url.pathname)) return;
  if (req.mode === "navigate") {
    // 頁面：先走網路，離線時用快取的外框
    event.respondWith(fetch(req).catch(async () => (await caches.match("/")) || Response.error()));
    return;
  }
  event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});

self.addEventListener("push", (event) => {
  let data: { title?: string; body?: string; url?: string; tag?: string } = {};
  try { data = event.data?.json() ?? {}; } catch { data = { body: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || "AgentOTP", {
    body: data.body || "",
    tag: data.tag,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: { url: data.url || "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // 只開自己網站的頁面，避免通知內容被拿來導向外站
  let url = "/";
  try {
    const u = new URL(String(event.notification.data?.url || "/"), self.location.origin);
    if (u.origin === self.location.origin) url = u.pathname + u.search + u.hash;
  } catch { /* use default */ }
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) {
        await w.focus();
        w.postMessage({ type: "navigate", url });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
