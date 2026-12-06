// 產生根金鑰 AGENTOTP_SECRET（32 個隨機 bytes，base64），寫成 JSON 給 `wrangler secret bulk` 用。
// 沒有 openssl 的電腦（例如 Windows）可以用這個代替 `openssl rand -base64 32`。
// 推播用的 VAPID 金鑰不用產生：首次設定時會自動產生並加密存在資料庫。
// 用法：node scripts/gen-secrets.mjs <輸出檔> [網站網址，當作 VAPID_SUBJECT，例如 https://agentotp.example.workers.dev]
// 產生後記得把 AGENTOTP_SECRET 另外存進密碼管理器：弄丟它就等於弄丟保險箱裡所有的 2FA 金鑰。
import { writeFileSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";

const out = process.argv[2];
if (!out) { console.error("用法：node scripts/gen-secrets.mjs <輸出檔> [網站網址]"); process.exit(1); }

const secrets = { AGENTOTP_SECRET: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64") };
// Apple 會拒絕無效的聯絡資訊（.invalid 網域、localhost），所以只接受 https 網址或 mailto:
const subject = process.argv[3];
if (subject) {
  if (!/^(https:\/\/|mailto:)/.test(subject)) { console.error("網站網址要用 https:// 或 mailto: 開頭"); process.exit(1); }
  secrets.VAPID_SUBJECT = subject;
}
// "wx"：檔案已經存在就失敗（檢查和建立是同一個動作，中間不會被別的程式搶先）
try {
  writeFileSync(out, JSON.stringify(secrets, null, 2), { mode: 0o600, flag: "wx" });
} catch (e) {
  if (e.code !== "EEXIST") throw e;
  console.error(`${out} 已經存在，為了不蓋掉舊的根金鑰，請換一個檔名`);
  process.exit(1);
}
console.log(`已寫入 ${out}（${Object.keys(secrets).join(", ")}）`);
console.log(`上傳：npx wrangler secret bulk ${out}，上傳後刪掉這個檔案。`);
