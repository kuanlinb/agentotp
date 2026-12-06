// 建立本機開發用的 .dev.vars（測試用根金鑰 + TEST_MODE），已存在就不動。
// 用法：node scripts/dev-setup.mjs [--force] [--port 5173]
import { writeFileSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";

const force = process.argv.includes("--force");
const portArg = process.argv.indexOf("--port");
const port = portArg > 0 ? process.argv[portArg + 1] : "5173";
// 本機用新部署的方式：只給根金鑰，推播金鑰在首次設定時自動產生
const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const lines = [
  `AGENTOTP_SECRET="${secret}"`,
  `ORIGIN="http://localhost:${port}"`,
  `RP_ID="localhost"`,
  `TEST_MODE="1"`,
];
try {
  // 沒加 --force 時用 "wx"：檔案已經存在就不動（檢查和建立是同一個動作）
  writeFileSync(".dev.vars", lines.join("\n") + "\n", { mode: 0o600, flag: force ? "w" : "wx" });
} catch (e) {
  if (e.code !== "EEXIST") throw e;
  console.log(".dev.vars 已存在（要重建請加 --force）");
  process.exit(0);
}
console.log("已建立 .dev.vars（本機測試用，和正式環境無關）");
