// 離線解密：網站掛了也能把 2FA 金鑰救出來，只需要 Node（不用安裝套件、不連網）。
// 用法：
//   node scripts/offline-decrypt.mjs <xxx.backup.json>
//       使用者在設定頁下載的加密備份；會問備份密碼（或設環境變數 BACKUP_PASSPHRASE）
//   node scripts/offline-decrypt.mjs <db-backup.json> --keys <secrets.json>
//       scripts/backup.mjs 匯出的整個資料庫；secrets.json 放部署時的 AGENTOTP_SECRET（改名前叫 AUTHBOX_SECRET，和/或舊的 ENC_KEYS）
// 輸出：每行一個 otpauth:// 網址，可以匯入任何驗證器 App。
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { webcrypto as crypto, hkdfSync, createHash } from "node:crypto";

const enc = new TextEncoder();
const unb64 = (s) => new Uint8Array(Buffer.from(s, "base64"));

export function toOtpauth(p) {
  const label = encodeURIComponent(p.label ? `${p.issuer}:${p.label}` : p.issuer);
  return `otpauth://totp/${label}?secret=${p.secret}&issuer=${encodeURIComponent(p.issuer)}&algorithm=${p.algorithm}&digits=${p.digits}&period=${p.period}`;
}

/** 使用者備份檔：PBKDF2-SHA256 → AES-256-GCM，AAD "authbox-backup/v1" */
export async function decryptUserBackup(file, passphrase) {
  if (file?.format !== "authbox-backup" || file.version !== 1) throw new Error("不是 Authbox 備份檔");
  // 和網頁端同樣的範圍：太大的值會讓這台電腦算很久（惡意檔案），太小代表加密太弱
  const it = file.kdf?.iterations;
  if (file.kdf?.name !== "PBKDF2" || !Number.isInteger(it) || it < 100_000 || it > 10_000_000) throw new Error("不支援的金鑰設定（iterations 要在 100,000 到 10,000,000 之間）");
  const base = await crypto.subtle.importKey("raw", enc.encode(passphrase.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: unb64(file.kdf.salt), iterations: file.kdf.iterations },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(file.cipher.iv), additionalData: enc.encode("authbox-backup/v1") }, key, unb64(file.data));
  } catch {
    throw new Error("密碼不對，或檔案損壞");
  }
  return JSON.parse(new TextDecoder().decode(plain)).accounts;
}

/**
 * 根金鑰的 bytes，和 shared/keys.ts 的 decodeSecret 同樣規則（test/unit/keys.test.ts 會核對兩邊一致）：
 * hex（64 個字元以上）→ base64 / base64url（至少 32 bytes）→ 其他 43 個字元以上的字串用 UTF-8 bytes（例如帶符號的密碼）
 */
export function decodeSecret(input) {
  const s = String(input).trim();
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0 && s.length >= 64) return Buffer.from(s, "hex");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
  if (/^[A-Za-z0-9+/]+=*$/.test(b64)) {
    const bytes = Buffer.from(b64, "base64");
    if (bytes.length >= 32) return bytes;
  }
  if (s.length >= 43) return Buffer.from(s, "utf8");
  throw new Error("根金鑰太短（至少 43 個字元，或 64 個 hex 字元）");
}

/** 根金鑰 → 資料金鑰（HKDF-SHA256，salt "authbox/v1"，info "data-key"），版本號是 "s" + sha256 前 8 碼 */
export function keyringFromSecrets(secrets) {
  const keys = new Map();
  if (secrets.ENC_KEYS) {
    for (const [v, k] of Object.entries(typeof secrets.ENC_KEYS === "string" ? JSON.parse(secrets.ENC_KEYS) : secrets.ENC_KEYS)) keys.set(v, unb64(k));
  }
  for (const name of ["AUTHBOX_SECRET_PREVIOUS", "AUTHBOX_SECRET", "AGENTOTP_SECRET_PREVIOUS", "AGENTOTP_SECRET"]) {
    if (!secrets[name]) continue;
    const data = new Uint8Array(hkdfSync("sha256", decodeSecret(secrets[name]), "authbox/v1", "data-key", 32));
    keys.set("s" + createHash("sha256").update(data).digest("hex").slice(0, 8), data);
  }
  return keys;
}

/** 資料庫的一列：AES-256-GCM，AAD "id|owner_id|key_version" */
export async function decryptRow(keys, row) {
  const raw = keys.get(row.key_version);
  if (!raw) throw new Error(`沒有金鑰版本 ${row.key_version}（secrets.json 少了哪一把？）`);
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(row.iv), additionalData: enc.encode(`${row.id}|${row.owner_id}|${row.key_version}`) }, key, unb64(row.secret_ct));
  return new TextDecoder().decode(pt);
}

/** 問密碼：輸入的字不顯示在螢幕上，也不會留在終端機的捲動紀錄裡 */
async function ask(q) {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: !!process.stdin.isTTY });
  if (process.stdin.isTTY) {
    rl._writeToOutput = (s) => { if (s.includes(q)) process.stderr.write(q); };
  }
  const a = await new Promise((r) => rl.question(q, r));
  rl.close();
  if (process.stdin.isTTY) process.stderr.write("\n");
  return a;
}

async function main() {
  const [file, flag, keysFile] = process.argv.slice(2);
  if (!file) {
    console.error("用法：node scripts/offline-decrypt.mjs <備份檔> [--keys secrets.json]");
    process.exit(1);
  }
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (flag === "--keys") {
    const keys = keyringFromSecrets(JSON.parse(readFileSync(keysFile, "utf8")));
    let failed = 0;
    for (const row of data.accounts ?? data) {
      try {
        console.log(toOtpauth({ ...row, secret: await decryptRow(keys, row) }));
      } catch (e) {
        failed++;
        console.error(`# ${row.issuer}：${e.message}`);
      }
    }
    if (failed) process.exit(2);
  } else {
    const pass = process.env.BACKUP_PASSPHRASE ?? (await ask("備份密碼："));
    for (const a of await decryptUserBackup(data, pass)) console.log(toOtpauth(a));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
