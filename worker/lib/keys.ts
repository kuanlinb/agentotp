// 金鑰環：舊的 ENC_KEYS（相容既有部署）＋ 由 AGENTOTP_SECRET（和換金鑰時的 AGENTOTP_SECRET_PREVIOUS）推導的資料金鑰。
// 改名前的 AUTHBOX_SECRET / AUTHBOX_SECRET_PREVIOUS 仍然有效。
import type { Env } from "../env";
import { decodeSecret, deriveBytes, type KeyPurpose } from "../../shared/keys";
import { hex, unb64 } from "./util";

interface Keyring {
  keys: Map<string, Uint8Array<ArrayBuffer>>;
  current: string | null;
  loginKey: Uint8Array<ArrayBuffer>;
  setupKey: Uint8Array<ArrayBuffer> | null;
}

const cache = new Map<string, Promise<Keyring>>();

async function derivedId(dataKey: Uint8Array<ArrayBuffer>) {
  return "s" + hex(new Uint8Array(await crypto.subtle.digest("SHA-256", dataKey))).slice(0, 8);
}

async function build(env: Env): Promise<Keyring> {
  const keys = new Map<string, Uint8Array<ArrayBuffer>>();
  if (env.ENC_KEYS) {
    let legacy: Record<string, string>;
    try {
      legacy = JSON.parse(env.ENC_KEYS);
    } catch {
      throw new Error("ENC_KEYS is not valid JSON");
    }
    for (const [v, b64] of Object.entries(legacy)) {
      const raw = unb64(b64);
      if (raw.length === 32) keys.set(v, raw);
    }
  }
  let current: string | null = env.ENC_KEY_CURRENT && keys.has(env.ENC_KEY_CURRENT) ? env.ENC_KEY_CURRENT : null;
  let setupKey: Uint8Array<ArrayBuffer> | null = null;
  let loginKey: Uint8Array<ArrayBuffer>;
  const derive = async (secret: string, purpose: KeyPurpose) => deriveBytes(decodeSecret(secret), purpose);

  // 舊名字的根金鑰（AUTHBOX_*）也放進金鑰環，換成新名字後舊資料仍解得開
  const root = rootSecret(env);
  for (const s of [env.AGENTOTP_SECRET_PREVIOUS, env.AUTHBOX_SECRET_PREVIOUS, env.AUTHBOX_SECRET]) {
    if (!s || s === root) continue;
    const prev = await derive(s, "data-key");
    keys.set(await derivedId(prev), prev);
  }
  if (root) {
    const data = await derive(root, "data-key");
    const id = await derivedId(data);
    keys.set(id, data);
    current ??= id; // 有設定 ENC_KEY_CURRENT（舊部署）就沿用，否則用新的
    loginKey = await derive(root, "login-hmac");
    setupKey = await derive(root, "setup-proof");
  } else {
    // 舊部署：登入 challenge 的金鑰沿用原本的推導方式
    loginKey = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`authbox-login-challenge|${env.ENC_KEYS}`)));
  }
  return { keys, current, loginKey, setupKey };
}

export function keyring(env: Env): Promise<Keyring> {
  const ck = [env.ENC_KEYS, env.ENC_KEY_CURRENT, env.AGENTOTP_SECRET, env.AGENTOTP_SECRET_PREVIOUS, env.AUTHBOX_SECRET, env.AUTHBOX_SECRET_PREVIOUS]
    .map((v) => v ?? "").join("|");
  let k = cache.get(ck);
  if (!k) {
    if (cache.size > 10) cache.clear();
    k = build(env);
    k.catch(() => cache.delete(ck));
    cache.set(ck, k);
  }
  return k;
}

/** 根金鑰：AGENTOTP_SECRET；改名前的部署用 AUTHBOX_SECRET */
export const rootSecret = (env: Env) => env.AGENTOTP_SECRET || env.AUTHBOX_SECRET;

export const secretConfigured = (env: Env) => !!(rootSecret(env) || env.ENC_KEYS);
