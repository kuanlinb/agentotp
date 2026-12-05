// 在正式環境建立邀請連結（第一個管理員、或管理員自己弄丟所有 Passkey 時用）。
// 需要已登入 wrangler；直接寫入 D1，所以控制 Cloudflare 帳號 = 最高權限。
// 用法：
//   node scripts/bootstrap.mjs admin                 建立「管理員」加入邀請
//   node scripts/bootstrap.mjs recover <user_id>     幫既有使用者建立復原邀請
//   node scripts/bootstrap.mjs user [數量]           建立一般使用者邀請（測試用）
import { execSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instanceOrigin, wranglerConfigArgs } from "./lib/config.mjs";

// 網址：環境變數 ORIGIN，否則 wrangler.prod.jsonc 的 vars.ORIGIN
const ORIGIN = instanceOrigin();
const [mode = "admin", arg] = process.argv.slice(2);
const now = Math.floor(Date.now() / 1000);
const id = () => randomBytes(10).toString("hex").slice(0, 16);
const n = mode === "user" ? Number(arg || 1) : 1;
const urls = [], stmts = [];
for (let i = 0; i < n; i++) {
  const token = randomBytes(24).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  const kind = mode === "recover" ? "recovery" : "join";
  const role = mode === "admin" ? "admin" : "user";
  const target = mode === "recover" ? `'${String(arg).replace(/[^a-z2-7]/g, "")}'` : "NULL";
  stmts.push(`INSERT INTO invites (id, token_hash, kind, role, target_user_id, note, created_at, expires_at) VALUES ('${id()}', '${hash}', '${kind}', '${role}', ${target}, 'bootstrap', ${now}, ${now + 86400});`);
  urls.push(`${ORIGIN}/invite#${token}`);
}
// SQL 寫進暫存檔再執行（Windows 的 shell 會把 --command 的內容拆散）
const dir = mkdtempSync(join(tmpdir(), "agentotp-"));
const file = join(dir, "invite.sql");
writeFileSync(file, stmts.join(String.fromCharCode(10)));
try {
  execSync(`npx wrangler d1 execute DB --remote ${wranglerConfigArgs().join(" ")} --file "${file}" --yes`, { stdio: ["ignore", "ignore", "inherit"] });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(urls.join("\n"));
