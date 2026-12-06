// 備份格式與匯出：加密備份檔（密碼在瀏覽器加密）、otpauth 網址、Google Authenticator 匯出 QR。
// 格式說明見 docs/backup.md；scripts/offline-decrypt.mjs 用同樣的格式離線解密。
import { base32Decode, type OtpParams } from "./otp";

export const BACKUP_FORMAT = "authbox-backup";
export const BACKUP_VERSION = 1;
export const PBKDF2_ITERATIONS = 600_000;
const AAD = new TextEncoder().encode("authbox-backup/v1");

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  created_at: string;
  count: number;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; iv: string };
  data: string;
}

const b64 = (b: Uint8Array) => {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function encryptBackup(accounts: OtpParams[], passphrase: string, iterations = PBKDF2_ITERATIONS): Promise<BackupFile> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, iterations);
  const plain = new TextEncoder().encode(JSON.stringify({ accounts }));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, plain);
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, created_at: new Date().toISOString(), count: accounts.length,
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: b64(salt) },
    cipher: { name: "AES-GCM", iv: b64(iv) },
    data: b64(new Uint8Array(ct)),
  };
}

export function isBackupFile(v: unknown): v is BackupFile {
  const f = v as BackupFile;
  return !!f && f.format === BACKUP_FORMAT && typeof f.data === "string" && !!f.kdf?.salt && !!f.cipher?.iv;
}

export class BackupError extends Error {
  constructor(public code: "bad_backup" | "wrong_passphrase", message: string) {
    super(message);
  }
}

export async function decryptBackup(file: unknown, passphrase: string): Promise<OtpParams[]> {
  if (!isBackupFile(file) || file.version !== BACKUP_VERSION) throw new BackupError("bad_backup", "Not an AgentOTP backup file");
  const iterations = file.kdf.iterations;
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 10_000_000) throw new BackupError("bad_backup", "Unsupported key settings");
  const key = await deriveKey(passphrase, unb64(file.kdf.salt), iterations);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(file.cipher.iv), additionalData: AAD }, key, unb64(file.data));
  } catch {
    throw new BackupError("wrong_passphrase", "Wrong passphrase, or the file is damaged");
  }
  const parsed = JSON.parse(new TextDecoder().decode(plain)) as { accounts?: OtpParams[] };
  if (!Array.isArray(parsed.accounts)) throw new BackupError("bad_backup", "Not an AgentOTP backup file");
  return parsed.accounts;
}

export function toOtpauth(p: OtpParams): string {
  const label = encodeURIComponent(p.label ? `${p.issuer}:${p.label}` : p.issuer);
  return `otpauth://totp/${label}?secret=${p.secret}&issuer=${encodeURIComponent(p.issuer)}&algorithm=${p.algorithm}&digits=${p.digits}&period=${p.period}`;
}

// ---- Google Authenticator 匯出（protobuf，和 shared/otp.ts 的 parseMigration 相反）----

function varint(n: number): number[] {
  const out: number[] = [];
  while (n > 127) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
const field = (num: number, bytes: number[] | Uint8Array) => [...varint(num * 8 + 2), ...varint(bytes.length), ...bytes];
const intField = (num: number, v: number) => [...varint(num * 8), ...varint(v)];

/** Google Authenticator 只支援 30 秒、6 或 8 位數 */
export const gaCompatible = (p: OtpParams) => p.period === 30 && (p.digits === 6 || p.digits === 8);

/** 每 10 個帳號一張 QR（太多會讓 QR 太密，手機掃不到） */
export function toMigrationUris(accounts: OtpParams[], perQr = 10): string[] {
  const ok = accounts.filter(gaCompatible);
  const algo = { SHA1: 1, SHA256: 2, SHA512: 3 } as const;
  const te = new TextEncoder();
  const batches = Math.max(1, Math.ceil(ok.length / perQr));
  const batchId = Math.floor(Math.random() * 2 ** 31);
  const uris: string[] = [];
  for (let i = 0; i < batches; i++) {
    const bytes: number[] = [];
    for (const p of ok.slice(i * perQr, (i + 1) * perQr)) {
      const name = p.label ? `${p.issuer}:${p.label}` : p.issuer;
      const otp = [
        ...field(1, base32Decode(p.secret)), ...field(2, te.encode(name)), ...field(3, te.encode(p.issuer)),
        ...intField(4, algo[p.algorithm]), ...intField(5, p.digits === 8 ? 2 : 1), ...intField(6, 2),
      ];
      bytes.push(...field(1, otp));
    }
    bytes.push(...intField(2, 1), ...intField(3, batches), ...intField(4, i), ...intField(5, batchId));
    uris.push(`otpauth-migration://offline?data=${encodeURIComponent(b64(new Uint8Array(bytes)))}`);
  }
  return ok.length ? uris : [];
}
