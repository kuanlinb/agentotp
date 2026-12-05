// secret 加密：AES-256-GCM，金鑰有版本號，AAD 綁定 id、擁有者和金鑰版本。
// 金鑰來自金鑰環（舊的 ENC_KEYS ＋ AGENTOTP_SECRET 推導），見 keys.ts。
import type { Env } from "../env";
import { b64, enc, dec, randomBytes, unb64 } from "./util";
import { keyring } from "./keys";

const keyCache = new WeakMap<Uint8Array, CryptoKey>();

async function aesKey(env: Env, version: string): Promise<CryptoKey> {
  const raw = (await keyring(env)).keys.get(version);
  if (!raw) throw new Error(`Unknown encryption key version ${version}`);
  let key = keyCache.get(raw);
  if (!key) {
    key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    keyCache.set(raw, key);
  }
  return key;
}

export async function currentKeyVersion(env: Env): Promise<string> {
  const v = (await keyring(env)).current;
  if (!v) throw new Error("No encryption key configured (set AGENTOTP_SECRET)");
  return v;
}

const aad = (accountId: string, ownerId: string, version: string) => enc.encode(`${accountId}|${ownerId}|${version}`);

/** 加密任意字串；id/owner 會綁進 AAD，密文搬到別列就解不開 */
export async function encryptSecret(env: Env, accountId: string, ownerId: string, secret: string) {
  const version = await currentKeyVersion(env);
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad(accountId, ownerId, version) },
    await aesKey(env, version),
    enc.encode(secret),
  );
  return { secret_ct: b64(new Uint8Array(ct)), iv: b64(iv), key_version: version };
}

export async function decryptSecret(
  env: Env,
  row: { id: string; owner_id: string; secret_ct: string; iv: string; key_version: string },
): Promise<string> {
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(row.iv), additionalData: aad(row.id, row.owner_id, row.key_version) },
    await aesKey(env, row.key_version),
    unb64(row.secret_ct),
  );
  return dec.decode(pt);
}
