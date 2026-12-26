// 推播用的 VAPID 金鑰：有設定環境變數就用；沒有就在首次設定時自動產生，私鑰加密後存在 instance 表
import type { Env } from "../env";
import { b64url } from "./util";
import { claimInstance, getInstance, setInstance } from "./config";
import { currentKeyVersion, decryptSecret, encryptSecret } from "./crypto";

export interface Vapid { publicKey: string; privateKey: string; subject: string }

interface Stored { pub: string; ct: string; iv: string; kv: string }

const AAD_ID = "instance";
const AAD_OWNER = "vapid";

export async function getVapid(env: Env): Promise<Vapid | null> {
  const subject = env.VAPID_SUBJECT || env.ORIGIN;
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
    return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject };
  }
  const raw = await getInstance(env, "vapid");
  if (!raw) return null;
  const s = JSON.parse(raw) as Stored;
  const privateKey = await decryptSecret(env, { id: AAD_ID, owner_id: AAD_OWNER, secret_ct: s.ct, iv: s.iv, key_version: s.kv });
  return { publicKey: s.pub, privateKey, subject };
}

/** 沒有 VAPID 金鑰時產生一組（只會成功一次）；回傳最後實際使用的公鑰 */
export async function ensureVapid(env: Env): Promise<string | null> {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return env.VAPID_PUBLIC_KEY;
  // undefined：存著的那把解不開（設定完成前換過根金鑰），換一把新的
  const old = await getVapid(env).catch(() => undefined);
  if (old) return old.publicKey;
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = b64url(new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer));
  const jwk = (await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey;
  const { secret_ct, iv, key_version } = await encryptSecret(env, AAD_ID, AAD_OWNER, jwk.d!);
  await (old === null ? claimInstance : setInstance)(env, "vapid", JSON.stringify({ pub, ct: secret_ct, iv, kv: key_version } satisfies Stored));
  return (await getVapid(env))?.publicKey ?? null;
}

/** 資料庫裡推播私鑰用的金鑰版本；用環境變數設定或還沒產生時是 null */
export async function vapidKeyVersion(env: Env): Promise<string | null> {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return null;
  const raw = await getInstance(env, "vapid");
  return raw ? (JSON.parse(raw) as Stored).kv : null;
}

/** 換金鑰後，把存在資料庫的推播私鑰改用新金鑰加密 */
export async function rekeyVapid(env: Env) {
  const raw = await getInstance(env, "vapid");
  if (!raw) return;
  const s = JSON.parse(raw) as Stored;
  if (s.kv === (await currentKeyVersion(env))) return;
  const d = await decryptSecret(env, { id: AAD_ID, owner_id: AAD_OWNER, secret_ct: s.ct, iv: s.iv, key_version: s.kv });
  const { secret_ct, iv, key_version } = await encryptSecret(env, AAD_ID, AAD_OWNER, d);
  await setInstance(env, "vapid", JSON.stringify({ pub: s.pub, ct: secret_ct, iv, kv: key_version } satisfies Stored));
}
