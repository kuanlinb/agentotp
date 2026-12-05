// 一鍵跑本機端到端測試：建立 .dev.vars → 套用本機資料表 → 啟動 vite dev → 跑 e2e（和選擇性的 MCP SDK 測試）→ 關掉伺服器。
// 用法：node scripts/run-e2e.mjs [--no-sdk] [--keep-server]
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const PORT = Number(process.env.E2E_PORT || 5173);
const BASE = `http://localhost:${PORT}`;
const win = process.platform === "win32";
const npx = win ? "npx.cmd" : "npx";
const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: win, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} 失敗（${r.status}）`);
};

// 每次重建 .dev.vars（資料庫也會清空），確保跑的是新部署的設定方式
run("node", ["scripts/dev-setup.mjs", "--force", "--port", String(PORT)]);
run(npx, ["wrangler", "d1", "migrations", "apply", "DB", "--local"], { stdio: ["ignore", "ignore", "inherit"] });
run(npx, ["wrangler", "d1", "execute", "DB", "--local", "--file", "scripts/reset-local.sql"], { stdio: ["ignore", "ignore", "inherit"] });

const alive = async () => fetch(`${BASE}/auth/me`).then((r) => r.ok, () => false);
let server = null;
if (!(await alive())) {
  server = spawn(npx, ["vite", "dev", "--port", String(PORT), "--strictPort"], { stdio: ["ignore", "pipe", "pipe"], shell: win });
  server.stdout.on("data", () => {});
  server.stderr.on("data", (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
  for (let i = 0; i < 90 && !(await alive()); i++) await new Promise((r) => setTimeout(r, 1000));
  if (!(await alive())) throw new Error("開發伺服器沒有起來");
}

let code = 0;
try {
  const e2e = spawnSync("node", ["tests/e2e.mjs", BASE], { stdio: "inherit" });
  code = e2e.status ?? 1;
  if (code === 0 && !process.argv.includes("--no-sdk")) {
    const py = [join(".venv", win ? "Scripts/python.exe" : "bin/python"), "python3", "python"].find((p) => p.includes(".venv") ? existsSync(p) : true);
    const sdk = spawnSync(py, ["-I", "tests/sdk_test.py", BASE, "test-results/sdk-token.json"], { stdio: "inherit", env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    code = sdk.status ?? 1;
  }
} finally {
  if (server && !process.argv.includes("--keep-server")) {
    if (win) spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    else server.kill("SIGTERM");
  }
}
process.exit(code);
