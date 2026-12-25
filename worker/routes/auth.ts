// Passkey 註冊（邀請制）、登入、重新驗證、加新 Passkey
import { Hono } from "hono";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse, type VerifiedRegistrationResponse,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import type { Context } from "hono";
import type { AppEnv } from "./session";
import { clearSessionCookie, dropOwnLinks, dropRecoveryLinks, loadSession, newSession, requireSudo, requireUser, writeSignedIn } from "./session";
import { batchIf } from "../lib/db";
import { HttpError, b64url, cleanText, clientIp, now, randomBytes, randomId, readJson, reqMeta, sha256hex, timingSafeEqual } from "../lib/util";
import { audit, dailyCounter, ipKey, rateLimit } from "../lib/core";
import { notifyUser, type PushSub } from "../lib/push";
import { keyring } from "../lib/keys";
import { passkeyName } from "../../shared/aaguid";

export const auth = new Hono<AppEnv>();

const CHALLENGE_TTL = 300;

async function saveChallenge(c: Context<AppEnv>, purpose: string, challenge: string, userId: string | null, data: unknown) {
  const id = randomId(24);
  await c.env.DB.prepare(`INSERT INTO challenges (id, purpose, user_id, challenge, data, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(id, purpose, userId, challenge, JSON.stringify(data ?? null), now() + CHALLENGE_TTL).run();
  return id;
}

/** 取出並刪除 challenge（只能用一次） */
async function takeChallenge(c: Context<AppEnv>, id: string, purpose: string) {
  const row = await c.env.DB.prepare(`DELETE FROM challenges WHERE id = ? AND purpose = ? RETURNING *`)
    .bind(String(id || ""), purpose).first<{ challenge: string; user_id: string | null; data: string; expires_at: number }>();
  if (!row || row.expires_at < now()) throw new HttpError(400, "Challenge expired", "challenge_expired");
  return { challenge: row.challenge, userId: row.user_id, data: JSON.parse(row.data || "null") };
}

/** 還能用的邀請：沒用過、沒過期，要復原的使用者也沒被停用 */
const OPEN_INVITE = `used_at IS NULL AND expires_at > ? AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = target_user_id AND u.disabled_at IS NOT NULL)`;

async function findInvite(c: Context<AppEnv>, by: "id" | "token_hash", value: string) {
  const inv = await c.env.DB.prepare(`SELECT *, ${OPEN_INVITE} AS open FROM invites WHERE ${by} = ?`).bind(now(), value).first<{
    id: string; kind: "join" | "recovery"; role: "admin" | "user"; target_user_id: string | null; note: string | null; used_at: number | null; open: number;
  }>();
  if (inv?.used_at) throw new HttpError(400, "Invite already used", "invite_used");
  if (!inv?.open) throw new HttpError(400, "Invite is invalid or expired", "invalid_invite");
  return inv;
}
const inviteByToken = async (c: Context<AppEnv>, token: string) => findInvite(c, "token_hash", await sha256hex(String(token || "")));

/** 寫入剛驗證過的新 Passkey */
function insertPasskey(c: Context<AppEnv>, userId: string, info: NonNullable<VerifiedRegistrationResponse["registrationInfo"]>, name: string | undefined) {
  const cred = info.credential;
  return c.env.DB.prepare(
    `INSERT INTO passkeys (cred_id, user_id, public_key, counter, transports, device_type, backed_up, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(cred.id, userId, isoBase64URL.fromBuffer(cred.publicKey), cred.counter, JSON.stringify(cred.transports ?? []),
    info.credentialDeviceType, info.credentialBackedUp ? 1 : 0, passkeyName(name, info.aaguid), now());
}

const rpInfo = (c: Context<AppEnv>) => ({ rpID: c.env.RP_ID, rpName: c.env.RP_NAME, origin: c.env.ORIGIN });

// 只限制會做事的請求（登入、註冊、邀請檢查）；GET /me 不限，否則同一個網路下的人會被誤判成登出
auth.use("*", async (c, next) => {
  if (c.req.method !== "GET") await rateLimit(c.env, c.env.IP_RL, `auth:${ipKey(clientIp(c.req.raw))}`, 60);
  await next();
});

// ---- 無狀態的登入 challenge：簽章帶在 challengeId 裡，產生時不寫資料庫（避免被灌爆寫入額度） ----

async function hmacKey(c: Context<AppEnv>) {
  const k = (await keyring(c.env)).loginKey;
  return crypto.subtle.importKey("raw", k, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function signLoginChallenge(c: Context<AppEnv>, challenge: string) {
  const payload = `${challenge}.${now() + CHALLENGE_TTL}`;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(c), new TextEncoder().encode(payload));
  return `${payload}.${b64u(sig)}`;
}

/** 驗證簽章與期限；成功登入後再把它記成「用過」（只有成功才寫資料庫） */
async function checkLoginChallenge(c: Context<AppEnv>, id: string) {
  const [challenge, exp, sig] = String(id || "").split(".");
  if (!challenge || !exp || !sig || Number(exp) < now()) throw new HttpError(400, "Challenge expired", "challenge_expired");
  const expect = b64u(await crypto.subtle.sign("HMAC", await hmacKey(c), new TextEncoder().encode(`${challenge}.${exp}`)));
  if (!timingSafeEqual(expect, sig)) throw new HttpError(400, "Challenge invalid", "challenge_invalid");
  const used = await c.env.DB.prepare(`SELECT 1 FROM challenges WHERE id = ? AND purpose = 'used-login'`).bind(sig).first();
  if (used) throw new HttpError(400, "Challenge already used", "challenge_reused");
  return { challenge, sig, exp: Number(exp) };
}

auth.get("/me", async (c) => {
  if (!(await loadSession(c))) return c.json({ user: null });
  const reauthAt = c.get("reauthAt");
  // 復原後的一次性提醒，只算復原前就有的連線：之後在新裝置上建立的不是舊裝置留下的。
  // 查不到（例如還沒套用 migration）就不提醒，不能讓人登不進來
  const notice = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM connections WHERE user_id = ?1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?2)
       AND created_at <= (SELECT recovery_notice_at FROM users WHERE id = ?1)`,
  ).bind(c.get("user").id, now()).first<{ n: number }>().catch(() => null);
  return c.json({ user: c.get("user"), sudo_until: reauthAt ? reauthAt + 300 : null, recovery_notice: notice?.n ? { connections: notice.n } : null });
});

auth.post("/invite/check", async (c) => {
  const { token } = await readJson<{ token: string }>(c.req);
  const inv = await inviteByToken(c, token);
  let name: string | null = null;
  if (inv.target_user_id) {
    name = (await c.env.DB.prepare(`SELECT display_name FROM users WHERE id = ?`).bind(inv.target_user_id).first<{ display_name: string }>())?.display_name ?? null;
  }
  return c.json({ kind: inv.kind, role: inv.role, note: inv.note, display_name: name });
});

auth.post("/register/options", async (c) => {
  const body = await readJson<{ token: string; display_name?: string }>(c.req);
  const inv = await inviteByToken(c, body.token);
  const { rpID, rpName } = rpInfo(c);
  let userId: string, displayName: string;
  let exclude: { id: string; transports?: string[] }[] = [];
  if (inv.kind === "recovery") {
    userId = inv.target_user_id!;
    const u = await c.env.DB.prepare(`SELECT display_name FROM users WHERE id = ?`).bind(userId).first<{ display_name: string }>();
    if (!u) throw new HttpError(400, "User to recover not found", "invalid_user");
    displayName = u.display_name;
    const { results } = await c.env.DB.prepare(`SELECT cred_id, transports FROM passkeys WHERE user_id = ?`).bind(userId).all<{ cred_id: string; transports: string | null }>();
    exclude = results.map((r) => ({ id: r.cred_id, transports: r.transports ? JSON.parse(r.transports) : undefined }));
  } else {
    displayName = cleanText(String(body.display_name || ""), 40);
    if (!displayName) throw new HttpError(400, "Name is required", "invalid_name");
    userId = randomId();
  }
  const options = await generateRegistrationOptions({
    rpName, rpID, userName: displayName, userDisplayName: displayName, userID: new TextEncoder().encode(userId),
    attestationType: "none", excludeCredentials: exclude,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const challengeId = await saveChallenge(c, "register", options.challenge, userId, { inviteId: inv.id, displayName });
  return c.json({ challengeId, options });
});

auth.post("/register/verify", async (c) => {
  const body = await readJson<{ challengeId: string; response: any; passkey_name?: string }>(c.req);
  const ch = await takeChallenge(c, body.challengeId, "register");
  const { rpID, origin } = rpInfo(c);
  const v = await verifyRegistrationResponse({
    response: body.response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID,
    requireUserVerification: true,
  }).catch(() => null);
  if (!v?.verified) throw new HttpError(400, "Passkey verification failed", "verification_failed");
  const inv = await findInvite(c, "id", ch.data.inviteId);
  const t = now();
  const userId = ch.userId!;
  const credId = v.registrationInfo.credential.id;
  const session = await newSession(c, userId, credId);
  const recovery = inv.kind === "recovery";
  // 用掉邀請、建立 Passkey、清掉舊裝置和登入是同一個寫入：邀請剛好被用掉或作廢時，什麼都不會留下
  const res = await batchIf(c.env, [`EXISTS (SELECT 1 FROM invites WHERE id = ? AND ${OPEN_INVITE})`, inv.id, t], [
    // 復原：舊裝置一律失效（登出、移除其他 Passkey、取消推播），遺失的手機不能再登入也不再收到通知
    ...(recovery ? [
      c.env.DB.prepare(`DELETE FROM push_subs WHERE user_id = ? RETURNING *`).bind(userId),
      c.env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`).bind(t, userId),
      c.env.DB.prepare(`DELETE FROM passkeys WHERE user_id = ? AND cred_id != ?`).bind(userId, credId),
    ] : [
      c.env.DB.prepare(`INSERT INTO users (id, display_name, role, created_at) VALUES (?, ?, ?, ?)`).bind(userId, ch.data.displayName, inv.role, t),
    ]),
    c.env.DB.prepare(`UPDATE invites SET used_at = ? WHERE id = ?`).bind(t, inv.id),
    // 舊裝置建立的連結、其他還沒用的復原連結也作廢
    ...(recovery ? [...dropOwnLinks(c.env, userId), dropRecoveryLinks(c.env, userId)] : []),
    insertPasskey(c, userId, v.registrationInfo, body.passkey_name),
    session.insert,
  ]);
  if (!res) {
    await findInvite(c, "id", inv.id);
    throw new HttpError(400, "Invite is invalid or expired", "invalid_invite");
  }
  if (recovery) {
    // AI 連線照常運作（不然無人看管的 agent 會停擺），登入後提醒一次要不要撤銷。舊裝置已經登出，不會再有新的連線；
    // 時間取到最後一個連線為止，之後建立的一定更晚（見 connectionTime）。少了這個欄位也要能復原，所以不放在上面那個寫入裡
    await c.env.DB.prepare(`UPDATE users SET recovery_notice_at = MAX(?1, COALESCE((SELECT MAX(created_at) FROM connections WHERE user_id = ?2), 0)) WHERE id = ?2`)
      .bind(now(), userId).run().catch((e: Error) => console.error("recovery notice failed", e.message));
  }
  await audit(c.env, {
    actor_user_id: userId, owner_user_id: userId, actor_type: "user", event: recovery ? "passkey.recovery" : "user.join",
    outcome: "ok", ...reqMeta(c.req.raw),
  });
  if (recovery) {
    // 通知剛取消推播的舊裝置：被別人用復原連結接管時，本人至少會知道
    await notifyUser(c.env, userId, (tx) => ({ ...tx.recoveryPasskey(), url: "/settings" }), res[0].results as unknown as PushSub[])
      .catch((e: Error) => console.error("recovery notify failed", e.message));
  }
  session.setCookie();
  return c.json({ ok: true });
});

auth.post("/login/options", async (c) => {
  const options = await generateAuthenticationOptions({ rpID: c.env.RP_ID, userVerification: "required" });
  return c.json({ challengeId: await signLoginChallenge(c, options.challenge), options });
});

const unknownCredential = () => new HttpError(400, "Unknown passkey or disabled account", "unknown_credential");

async function verifyAssertion(c: Context<AppEnv>, ch: { challenge: string }, response: any, mustBeUser?: string) {
  const credId = String(response?.id || "");
  const pk = await c.env.DB.prepare(
    `SELECT p.*, u.disabled_at FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.cred_id = ?`,
  ).bind(credId).first<{ cred_id: string; user_id: string; public_key: string; counter: number; transports: string | null; disabled_at: number | null }>();
  if (!pk || pk.disabled_at) throw unknownCredential();
  if (mustBeUser && pk.user_id !== mustBeUser) throw new HttpError(400, "Passkey belongs to another user", "wrong_user");
  const v = await verifyAuthenticationResponse({
    response, expectedChallenge: ch.challenge, expectedOrigin: c.env.ORIGIN, expectedRPID: c.env.RP_ID,
    requireUserVerification: true,
    credential: {
      id: pk.cred_id, publicKey: isoBase64URL.toBuffer(pk.public_key), counter: pk.counter,
      transports: pk.transports ? JSON.parse(pk.transports) : undefined,
    },
  }).catch(() => null);
  if (!v?.verified) throw new HttpError(400, "Passkey verification failed", "verification_failed");
  await c.env.DB.prepare(`UPDATE passkeys SET counter = ?, last_used_at = ? WHERE cred_id = ?`)
    .bind(v.authenticationInfo.newCounter, now(), pk.cred_id).run();
  return pk.user_id;
}

auth.post("/login/verify", async (c) => {
  const body = await readJson<{ challengeId: string; response: any }>(c.req);
  const ch = await checkLoginChallenge(c, body.challengeId);
  let userId: string;
  try {
    userId = await verifyAssertion(c, ch, body.response);
  } catch (e) {
    // 失敗才寫 D1 計數：每個 IP 每分鐘最多 10 次失敗
    await rateLimit(c.env, undefined, `authfail:${ipKey(clientIp(c.req.raw))}`, 10, true);
    throw e;
  }
  // 記成用過（防重放），重複就拒絕
  const ins = await c.env.DB.prepare(`INSERT OR IGNORE INTO challenges (id, purpose, user_id, challenge, data, expires_at) VALUES (?, 'used-login', ?, '', NULL, ?)`)
    .bind(ch.sig, userId, ch.exp).run();
  if (ins.meta.changes !== 1) throw new HttpError(400, "Challenge already used", "challenge_reused");
  const session = await newSession(c, userId, String(body.response.id));
  if ((await session.insert.run()).meta.changes !== 1) throw unknownCredential();
  session.setCookie();
  await audit(c.env, { actor_user_id: userId, owner_user_id: userId, actor_type: "user", event: "login", outcome: "ok", ...reqMeta(c.req.raw) });
  return c.json({ ok: true });
});

auth.post("/logout", async (c) => {
  if (await loadSession(c)) {
    await c.env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE id_hash = ?`).bind(now(), c.get("sessionHash")).run();
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// ---- 重新驗證（敏感動作前）----

auth.post("/sudo/options", requireUser, async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(`SELECT cred_id, transports FROM passkeys WHERE user_id = ?`).bind(user.id).all<{ cred_id: string; transports: string | null }>();
  const options = await generateAuthenticationOptions({
    rpID: c.env.RP_ID, userVerification: "required",
    allowCredentials: results.map((r) => ({ id: r.cred_id, transports: r.transports ? JSON.parse(r.transports) : undefined })),
  });
  const challengeId = await saveChallenge(c, "sudo", options.challenge, user.id, null);
  return c.json({ challengeId, options });
});

auth.post("/sudo/verify", requireUser, async (c) => {
  const body = await readJson<{ challengeId: string; response: any }>(c.req);
  const ch = await takeChallenge(c, body.challengeId, "sudo");
  const user = c.get("user");
  if (ch.userId !== user.id) throw new HttpError(400, "Challenge belongs to another user", "wrong_user");
  await verifyAssertion(c, ch, body.response, user.id);
  // 確認的途中這把 Passkey 剛好被移除，就不算確認過
  const r = await c.env.DB.prepare(
    `UPDATE sessions SET reauth_at = ? WHERE id_hash = ? AND EXISTS (SELECT 1 FROM passkeys WHERE cred_id = ? AND user_id = ?)`,
  ).bind(now(), c.get("sessionHash"), String(body.response.id), user.id).run();
  if (r.meta.changes !== 1) throw unknownCredential();
  return c.json({ ok: true, sudo_until: now() + 300 });
});

// ---- 已登入時加新的 Passkey（例如另一台裝置）----

auth.post("/passkey/options", requireUser, async (c) => {
  requireSudo(c);
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(`SELECT cred_id, transports FROM passkeys WHERE user_id = ?`).bind(user.id).all<{ cred_id: string; transports: string | null }>();
  const options = await generateRegistrationOptions({
    rpName: c.env.RP_NAME, rpID: c.env.RP_ID, userName: user.display_name, userDisplayName: user.display_name,
    userID: new TextEncoder().encode(user.id), attestationType: "none",
    excludeCredentials: results.map((r) => ({ id: r.cred_id, transports: r.transports ? JSON.parse(r.transports) : undefined })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const challengeId = await saveChallenge(c, "addkey", options.challenge, user.id, null);
  return c.json({ challengeId, options });
});

auth.post("/passkey/verify", requireUser, async (c) => {
  requireSudo(c);
  const body = await readJson<{ challengeId: string; response: any; passkey_name?: string }>(c.req);
  const ch = await takeChallenge(c, body.challengeId, "addkey");
  const user = c.get("user");
  if (ch.userId !== user.id) throw new HttpError(400, "Challenge belongs to another user", "wrong_user");
  const v = await verifyRegistrationResponse({
    response: body.response, expectedChallenge: ch.challenge, expectedOrigin: c.env.ORIGIN, expectedRPID: c.env.RP_ID,
    requireUserVerification: true,
  }).catch(() => null);
  if (!v?.verified) throw new HttpError(400, "Passkey verification failed", "verification_failed");
  await writeSignedIn(c, [insertPasskey(c, user.id, v.registrationInfo, body.passkey_name)]);
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "passkey.add", outcome: "ok", ...reqMeta(c.req.raw) });
  return c.json({ ok: true });
});

// ---- 加一台自己的裝置（例如在電腦上設定好，要加手機）----
// 已登入、5 分鐘內確認過身分的人產生一次性連結（電腦上顯示成 QR code），手機打開後在手機上建立 Passkey，
// 加到同一個使用者。連結 10 分鐘內有效、只能用一次、同時只會有一個；token 只存雜湊，放在網址 # 後面不會進伺服器紀錄。

const DEVICE_LINK_TTL = 600;
const badDeviceLink = () => new HttpError(400, "This add-device link is invalid, used or expired", "invalid_device_link");

auth.post("/device-link", requireUser, async (c) => {
  requireSudo(c);
  const user = c.get("user");
  if (!(await dailyCounter(c.env, `devlink:${user.id}`, 20))) throw new HttpError(429, "Daily limit for add-device links reached", "device_link_limit");
  const token = b64url(randomBytes(24));
  await writeSignedIn(c, [
    c.env.DB.prepare(`DELETE FROM challenges WHERE purpose = 'device-link' AND user_id = ?`).bind(user.id),
    c.env.DB.prepare(`INSERT INTO challenges (id, purpose, user_id, challenge, data, expires_at) VALUES (?, 'device-link', ?, '', NULL, ?)`)
      .bind(await sha256hex(token), user.id, now() + DEVICE_LINK_TTL),
  ]);
  await audit(c.env, { actor_user_id: user.id, owner_user_id: user.id, actor_type: "user", event: "device_link.create", outcome: "ok", ...reqMeta(c.req.raw) });
  return c.json({ url: `${c.env.ORIGIN}/add-device#${token}`, expires_in: DEVICE_LINK_TTL });
});

/** 關掉 QR code 視窗時，把還沒用的連結作廢 */
auth.post("/device-link/cancel", requireUser, async (c) => {
  await c.env.DB.prepare(`DELETE FROM challenges WHERE purpose = 'device-link' AND user_id = ?`).bind(c.get("user").id).run();
  return c.json({ ok: true });
});

async function findDeviceLink(c: Context<AppEnv>, token: unknown) {
  const id = await sha256hex(String(token || ""));
  const row = await c.env.DB.prepare(
    `SELECT ch.user_id, ch.expires_at, u.display_name, u.disabled_at FROM challenges ch JOIN users u ON u.id = ch.user_id
      WHERE ch.id = ? AND ch.purpose = 'device-link'`,
  ).bind(id).first<{ user_id: string; expires_at: number; display_name: string; disabled_at: number | null }>();
  if (!row || row.expires_at < now() || row.disabled_at) {
    // 失敗才寫 D1 計數（token 有 192 bits 猜不到，這只是擋亂打）
    await rateLimit(c.env, undefined, `devlinkfail:${ipKey(clientIp(c.req.raw))}`, 10, true);
    throw badDeviceLink();
  }
  return { id, ...row };
}

auth.post("/device-link/check", async (c) => {
  const { token } = await readJson<{ token?: string }>(c.req).catch(() => ({ token: "" }));
  const link = await findDeviceLink(c, token);
  return c.json({ display_name: link.display_name, expires_at: link.expires_at });
});

auth.post("/device-link/options", async (c) => {
  const { token } = await readJson<{ token?: string }>(c.req).catch(() => ({ token: "" }));
  const link = await findDeviceLink(c, token);
  const { results } = await c.env.DB.prepare(`SELECT cred_id, transports FROM passkeys WHERE user_id = ?`).bind(link.user_id).all<{ cred_id: string; transports: string | null }>();
  const options = await generateRegistrationOptions({
    rpName: c.env.RP_NAME, rpID: c.env.RP_ID, userName: link.display_name, userDisplayName: link.display_name,
    userID: new TextEncoder().encode(link.user_id), attestationType: "none",
    excludeCredentials: results.map((r) => ({ id: r.cred_id, transports: r.transports ? JSON.parse(r.transports) : undefined })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  const challengeId = await saveChallenge(c, "devreg", options.challenge, link.user_id, { linkId: link.id });
  return c.json({ challengeId, options });
});

auth.post("/device-link/verify", async (c) => {
  const body = await readJson<{ challengeId: string; response: any; passkey_name?: string }>(c.req);
  const ch = await takeChallenge(c, body.challengeId, "devreg");
  const v = await verifyRegistrationResponse({
    response: body.response, expectedChallenge: ch.challenge, expectedOrigin: c.env.ORIGIN, expectedRPID: c.env.RP_ID,
    requireUserVerification: true,
  }).catch(() => null);
  if (!v?.verified) throw new HttpError(400, "Passkey verification failed", "verification_failed");
  const userId = ch.userId!;
  const linkId = String(ch.data?.linkId || "");
  const session = await newSession(c, userId, v.registrationInfo.credential.id);
  // 用掉連結、加 Passkey 和登入是同一個寫入：連結已經用過或作廢、使用者被停用，就什麼都不加
  const res = await batchIf(c.env, [
    `EXISTS (SELECT 1 FROM challenges ch JOIN users u ON u.id = ch.user_id
      WHERE ch.id = ? AND ch.purpose = 'device-link' AND ch.user_id = ? AND ch.expires_at >= ? AND u.disabled_at IS NULL)`, linkId, userId, now(),
  ], [
    c.env.DB.prepare(`DELETE FROM challenges WHERE id = ?`).bind(linkId),
    insertPasskey(c, userId, v.registrationInfo, body.passkey_name),
    session.insert,
  ]);
  if (!res) throw badDeviceLink();
  await audit(c.env, { actor_user_id: userId, owner_user_id: userId, actor_type: "user", event: "passkey.device_link", outcome: "ok", ...reqMeta(c.req.raw) });
  // 其他裝置收到通知：連結被別人拿去用時，本人會知道
  await notifyUser(c.env, userId, (tx) => ({ ...tx.deviceLinkPasskey(), url: "/settings" })).catch((e: Error) => console.error("device link notify failed", e.message));
  session.setCookie();
  return c.json({ ok: true });
});
