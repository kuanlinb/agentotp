// 驗證推播加密：用函式庫產生 aes128gcm 酬載，交給 Python http_ece 獨立解密。
import { buildPushPayload } from "@block65/webcrypto-web-push";
import { webcrypto as crypto } from "node:crypto";
import { writeFileSync } from "node:fs";
const b64u = (b) => Buffer.from(b).toString("base64url");
// 模擬瀏覽器的訂閱金鑰
const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const uaPub = new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey));
const uaPriv = await crypto.subtle.exportKey("jwk", ua.privateKey);
const auth = crypto.getRandomValues(new Uint8Array(16));
// VAPID
const vk = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
const vapid = { subject: "mailto:t@example.test", publicKey: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", vk.publicKey))), privateKey: (await crypto.subtle.exportKey("jwk", vk.privateKey)).d };
const msg = JSON.stringify({ title: "AI 要求驗證碼", body: "測試 🎉", url: "/approve/x" });
const payload = await buildPushPayload({ data: msg, options: { ttl: 60, urgency: "high" } },
  { endpoint: "https://push.example.test/abc", expirationTime: null, keys: { p256dh: b64u(uaPub), auth: b64u(auth) } }, vapid);
const body = Buffer.from(await new Response(payload.body).arrayBuffer());
writeFileSync(process.argv[2], JSON.stringify({ headers: payload.headers, body: body.toString("base64"), ua_private_d: uaPriv.d, ua_public: b64u(uaPub), auth: b64u(auth), expected: msg, vapid_public: vapid.publicKey }));
console.log("payload bytes", body.length);
