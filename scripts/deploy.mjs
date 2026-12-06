// Build and deploy. Used by `npm run deploy` (and so by the Deploy to Cloudflare button).
//
// Without wrangler.prod.jsonc: deploys the public wrangler.jsonc. `wrangler deploy` creates the
// D1 database and KV namespace on the first run; migrations are applied before the deploy when the
// database already exists, and again right after it (the first deploy is what creates the database).
//
// With wrangler.prod.jsonc (an owner's existing instance): merges it over wrangler.jsonc, prints the
// pending migrations and deploys code only. Pass --migrate to apply migrations first; take a D1 Time
// Travel bookmark before you do.
//
// Usage: node scripts/deploy.mjs [--migrate] [--dry-run]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { hasOverlay, loadConfig, ROOT } from "./lib/config.mjs";

const win = process.platform === "win32";
const npx = win ? "npx.cmd" : "npx";
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const run = (cmd, a, { env = {}, mayFail = false } = {}) => {
  console.log(`> ${cmd} ${a.join(" ")}`);
  const r = spawnSync(cmd, a, { stdio: "inherit", shell: win, cwd: ROOT, env: { ...process.env, ...env } });
  if (r.status !== 0 && !mayFail) process.exit(r.status ?? 1);
  return r.status === 0;
};

const overlay = hasOverlay();
const { config, path } = loadConfig();
const cfg = relative(ROOT, path);
const d1 = (cmd, opts) => run(npx, ["wrangler", "d1", "migrations", cmd, "DB", "--remote", "--config", cfg], opts);
console.log(`Worker "${config.name}" from ${cfg}${overlay ? " (wrangler.prod.jsonc merged)" : ""}`);

if (dryRun) {
  // nothing remote
} else if (overlay) {
  if (args.includes("--migrate")) d1("apply");
  else d1("list");
} else {
  // On a first deploy the database does not exist yet, so this fails; the apply after the deploy is the one that
  // counts. Its output is held back so a newcomer reading the build log does not see a red ERROR for nothing.
  const cmd = ["wrangler", "d1", "migrations", "apply", "DB", "--remote", "--config", cfg];
  console.log(`> ${npx} ${cmd.join(" ")}`);
  const r = spawnSync(npx, cmd, { stdio: ["inherit", "pipe", "pipe"], shell: win, cwd: ROOT, encoding: "utf8" });
  if (r.status === 0) process.stdout.write(r.stdout || "");
  else {
    const reason = [r.stdout, r.stderr].join("\n").split("\n").map((l) => l.replace(/^.*\[ERROR\]\s*/, "").trim())
      .find((l) => /not found|does not exist|couldn't find|no database/i.test(l));
    console.log("Migrations will run after the deploy instead (normal on a first deploy: the database is created by it).");
    if (reason) console.log(`  (${reason})`);
  }
}

// Workers Builds (the Deploy button) runs `npm run build` before this script; building again would only double
// the wait. Skip it there when the build output for the public config is already present.
const built = existsSync(join(ROOT, "dist")) && readdirSync(join(ROOT, "dist")).some((d) => existsSync(join(ROOT, "dist", d, "wrangler.json")));
if (process.env.WORKERS_CI === "1" && !overlay && built) {
  console.log("Using the build from the build step (dist/).");
} else {
  // The Vite plugin reads this variable instead of wrangler.jsonc and writes dist/<name>/wrangler.json,
  // which `wrangler deploy` then picks up through .wrangler/deploy/config.json
  run(npx, ["vite", "build"], { env: { CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH: path } });
}
// stdout is captured (and echoed) to find the deployed URL for the closing message
console.log(`> ${npx} wrangler deploy${dryRun ? " --dry-run" : ""}`);
const deployed = spawnSync(npx, ["wrangler", "deploy", ...(dryRun ? ["--dry-run"] : [])],
  { stdio: ["inherit", "pipe", "inherit"], shell: win, cwd: ROOT, encoding: "utf8" });
process.stdout.write(deployed.stdout || "");
if (deployed.status !== 0) process.exit(deployed.status ?? 1);
const url = (deployed.stdout || "").match(/https:\/\/[\w.-]+\.workers\.dev\b/)?.[0];

if (!dryRun && !overlay) d1("apply");

// The Deploy to Cloudflare button leaves people on the build log, so its last lines say what to do next
if (!dryRun && !overlay) {
  const line = "=".repeat(72);
  const where = url || "your Worker's URL (Workers & Pages > your Worker > Visit)";
  console.log([
    "", line,
    "  AgentOTP is deployed.",
    `  Next: open ${where}`,
    "  New instance? Paste your root secret (AGENTOTP_SECRET) there to become its admin.",
    `  下一步：打開 ${url || "你的 Worker 網址"}，新站要貼上根金鑰，成為管理員。`,
    line,
  ].join("\n"));
}
