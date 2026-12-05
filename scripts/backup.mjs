// 管理員備份：把正式環境資料庫裡所有帳號（加密過的）存成 JSON。需要已登入 wrangler。
// 檔案本身還是加密的；要解開必須有部署時的根金鑰（AGENTOTP_SECRET、改名前的 AUTHBOX_SECRET 或舊的 ENC_KEYS），用 scripts/offline-decrypt.mjs --keys。
// 用法：node scripts/backup.mjs [輸出檔]   （預設 ~/.agentotp/db-backup-<日期>.json，不要放在雲端同步資料夾或 git 裡）
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { wranglerConfigArgs } from "./lib/config.mjs";

const out = process.argv[2] || join(homedir(), ".agentotp", `db-backup-${new Date().toISOString().slice(0, 10)}.json`);
const sql = "SELECT id, owner_id, issuer, label, secret_ct, iv, key_version, algorithm, digits, period FROM accounts";
const raw = execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["wrangler", "d1", "execute", "DB", "--remote", ...wranglerConfigArgs(), "--json", "--command", sql], {
  encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], shell: process.platform === "win32",
});
const accounts = JSON.parse(raw)[0].results;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ format: "authbox-db-backup", created_at: new Date().toISOString(), accounts }, null, 2), { mode: 0o600 });
console.log(`已備份 ${accounts.length} 個帳號到 ${out}`);
