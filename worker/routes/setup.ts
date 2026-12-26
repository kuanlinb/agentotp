// 首次設定（/setup）與緊急復原（/recover）：都要證明手上有根金鑰 AGENTOTP_SECRET。
// 瀏覽器用根金鑰對伺服器給的 nonce 算 HMAC，根金鑰本身不會送出。
import { Hono } from "hono";
import type { Context } from "hono";
import { dropInvites, type AppEnv } from "./session";
import { HttpError, b64url, clientIp, now, randomBytes, randomId, readJson, reqMeta, sha256hex } from "../lib/util";
import { audit, ipKey, rateLimit } from "../lib/core";
import { keyring, rootSecret } from "../lib/keys";
import { decodeSecret } from "../../shared/keys";
import { claimInstance, setInstance } from "../lib/config";
import { ensureVapid } from "../lib/vapid";
import { notifyUser } from "../lib/push";

export const setup = new Hono<AppEnv>();

const NONCE_TTL = 300;
const INVITE_TTL = 3600;

async function hmac(raw: Uint8Array<ArrayBuffer>, msg: string) {
  const k = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg))));
}

/** 長度相同才逐字比，避免時間差洩漏 */
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const hasAdmin = async (c: Context<AppEnv>) =>
  !!(await c.env.DB.prepare(`SELECT 1 FROM users WHERE role = 'admin' AND disabled_at IS NULL LIMIT 1`).first());

/** 檢查 nonce 簽章、期限和根金鑰證明；成功後把 nonce 記成用過 */
async function checkProof(c: Context<AppEnv>, purpose: "setup" | "recover") {
  const ring = await keyring(c.env);
  if (!ring.setupKey) throw new HttpError(404, "AGENTOTP_SECRET is not configured", "no_root_secret");
  const body = await readJson<{ nonce?: string; proof?: string }>(c.req).catch(() => ({}) as { nonce?: string; proof?: string });
  const [rand, exp, sig] = String(body.nonce || "").split(".");
  const fail = async (status: number, msg: string, code: string) => {
    await rateLimit(c.env, undefined, `setupfail:${ipKey(clientIp(c.req.raw))}`, 5, true);
    return new HttpError(status, msg, code);
  };
  if (!rand || !exp || !sig || Number(exp) < now()) throw await fail(400, "Challenge expired", "challenge_expired");
  if (!safeEqual(sig, await hmac(ring.loginKey, `${purpose}.${rand}.${exp}`))) throw await fail(400, "Challenge invalid", "challenge_invalid");
  if (!safeEqual(String(body.proof || ""), await hmac(ring.setupKey, String(body.nonce)))) {
    throw await fail(403, "Wrong root secret", "bad_proof");
  }
  const used = await c.env.DB.prepare(`INSERT OR IGNORE INTO challenges (id, purpose, user_id, challenge, data, expires_at) VALUES (?, 'used-setup', NULL, '', NULL, ?)`)
    .bind(sig, Number(exp)).run();
  if (used.meta.changes !== 1) throw new HttpError(400, "Challenge already used", "challenge_reused");
}

async function mintInvite(c: Context<AppEnv>, kind: "join" | "recovery", targetUserId: string | null, note: string) {
  const token = b64url(randomBytes(24));
  const id = randomId();
  const t = now();
  await c.env.DB.prepare(
    `INSERT INTO invites (id, token_hash, kind, role, target_user_id, note, created_by, created_at, expires_at) VALUES (?, ?, ?, 'admin', ?, ?, NULL, ?, ?)`,
  ).bind(id, await sha256hex(token), kind, targetUserId, note, t, t + INVITE_TTL).run();
  return `${c.env.ORIGIN}/invite#${token}`;
}

/**
 * 根金鑰的狀態（只回報有沒有、能不能用，絕不回傳值本身）：
 * ok = 可以用（或是只有舊的 ENC_KEYS 的舊部署）；missing = 完全沒設定；invalid = 有設定但格式不對或太短
 */
function rootSecretState(c: Context<AppEnv>): { state: "ok" | "missing" | "invalid"; error?: string } {
  const root = rootSecret(c.env);
  if (!root) return { state: c.env.ENC_KEYS ? "ok" : "missing" };
  try {
    decodeSecret(root);
    return { state: "ok" };
  } catch (e) {
    return { state: "invalid", error: (e as { code?: string }).code ?? "root_secret_format" };
  }
}

setup.get("/status", async (c) => {
  const admin = await hasAdmin(c);
  let secret = rootSecretState(c);
  // 金鑰不能用時不建金鑰環（會丟例外變成 500），直接回報狀態，讓網頁說明怎麼修。
  // 根金鑰本身沒問題、但 AGENTOTP_SECRET_PREVIOUS 之類的舊金鑰壞掉時，金鑰環一樣建不起來
  const ring = secret.state === "ok"
    ? await keyring(c.env).catch((e: { code?: string }) => { secret = { state: "invalid", error: e.code ?? "root_secret_format" }; return null; })
    : null;
  return c.json({
    needs_setup: !admin,
    root_secret: !!ring?.setupKey,
    root_secret_state: secret.state,
    ...(secret.error && { root_secret_error: secret.error }),
    recover_enabled: admin && !!ring?.setupKey && c.env.BREAK_GLASS !== "0",
  });
});

// nonce 不寫資料庫：用登入 challenge 的金鑰簽名，帶上用途和期限
setup.post("/challenge", async (c) => {
  const { purpose } = await readJson<{ purpose?: string }>(c.req).catch(() => ({ purpose: "" }));
  if (purpose !== "setup" && purpose !== "recover") throw new HttpError(400, "Invalid purpose", "bad_purpose");
  const ring = await keyring(c.env);
  const rand = b64url(randomBytes(18));
  const exp = now() + NONCE_TTL;
  return c.json({ nonce: `${rand}.${exp}.${await hmac(ring.loginKey, `${purpose}.${rand}.${exp}`)}` });
});

setup.post("/claim", async (c) => {
  await checkProof(c, "setup");
  if (await hasAdmin(c)) throw new HttpError(410, "Already set up", "already_setup");
  // 記下第一次設定的時間；管理員還沒註冊完（例如邀請過期）可以再拿一次邀請
  await claimInstance(c.env, "setup_at", String(now()));
  if (!c.env.ORIGIN_PINNED) await setInstance(c.env, "origin", c.env.ORIGIN);
  await ensureVapid(c.env);
  await dropInvites(c.env, `note = 'First-time setup' AND created_by IS NULL`).run(); // 只有最新的連結能用，不會變成兩個管理員
  const url = await mintInvite(c, "join", null, "First-time setup");
  await audit(c.env, { actor_user_id: null, owner_user_id: null, actor_type: "system", event: "instance.setup", outcome: "ok", ...reqMeta(c.req.raw) });
  return c.json({ url, expires_in: INVITE_TTL });
});

setup.post("/recover", async (c) => {
  if (c.env.BREAK_GLASS === "0") throw new HttpError(404, "Break-glass recovery is disabled", "recover_disabled");
  await checkProof(c, "recover");
  const admin = await c.env.DB.prepare(`SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL ORDER BY created_at LIMIT 1`).first<{ id: string }>();
  if (!admin) throw new HttpError(400, "No admin yet; use first-time setup", "needs_setup");
  const url = await mintInvite(c, "recovery", admin.id, "Break-glass recovery");
  await audit(c.env, { actor_user_id: null, owner_user_id: admin.id, actor_type: "system", event: "instance.break_glass", outcome: "ok", ...reqMeta(c.req.raw) });
  const { results } = await c.env.DB.prepare(`SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL`).all<{ id: string }>();
  c.executionCtx.waitUntil(Promise.all(results.map((u) =>
    notifyUser(c.env, u.id, (tx) => ({ ...tx.breakGlass(), url: "/activity" })))));
  return c.json({ url, expires_in: INVITE_TTL });
});
