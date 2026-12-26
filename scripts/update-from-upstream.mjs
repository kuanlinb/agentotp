// Updates a copy of AgentOTP made by the Deploy to Cloudflare button. That copy is a clone, not a fork, so
// GitHub has no "Sync fork" for it. Run by .github/workflows/update.yml (Actions → Update AgentOTP), or by hand
// from the root of your copy:  node scripts/update-from-upstream.mjs --ref latest
//
// What it does, and only stages (git add); the workflow commits and pushes:
//   - fetches an AgentOTP release (or main) from the upstream repository,
//   - replaces every file with the upstream version, except .github/workflows (a workflow's GITHUB_TOKEN may not
//     change workflow files) and wrangler.jsonc, which is merged: your Worker name, vars, routes and the D1 / KV
//     ids Cloudflare wrote into it are kept, so the update keeps using your database,
//   - removes .github/dependabot.yml, which is for the upstream project (merge updates with this script instead).
// It refuses to go back to an older version unless you pass --force.
//
// Options: --ref latest|main|vX.Y.Z (default latest)  --upstream <git url>  --message-file <path>  --force
// Self-contained on purpose: the workflow runs the newest copy of this file from upstream main.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
const UPSTREAM = opt("--upstream", "https://github.com/kuanlinb/agentotp.git");
const FORCE = argv.includes("--force");
const MESSAGE_FILE = opt("--message-file", "");
let ref = opt("--ref", "latest");

const die = (msg) => { console.error(`\n${msg}`); process.exit(1); };
const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();

if (!/^(latest|main|v\d+\.\d+\.\d+)$/.test(ref)) die(`--ref must be latest, main or a release tag such as v2.3.0 (got "${ref}").`);
if (!existsSync("wrangler.jsonc") || !existsSync("shared/brand.ts")) die("Run this from the root of your AgentOTP repository.");
if (git("status", "--porcelain")) die("You have uncommitted changes. Commit or discard them first.");

if (ref === "latest") {
  const m = UPSTREAM.match(/github\.com[/:]([^/]+\/[^/.]+)/);
  try {
    const r = await fetch(`https://api.github.com/repos/${m[1]}/releases/latest`, { headers: { accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    ref = (await r.json()).tag_name;
  } catch (e) {
    die(`Could not look up the latest release (${e.message}). Pass --ref with a tag such as v2.3.0, or main.`);
  }
}

console.log(`Fetching ${ref} from ${UPSTREAM}`);
git("fetch", "--quiet", "--depth", "1", UPSTREAM, ref.startsWith("v") ? `refs/tags/${ref}` : ref);
const target = git("rev-parse", "FETCH_HEAD");

const versionOf = (text) => text.match(/APP_VERSION\s*=\s*"([^"]+)"/)?.[1] ?? "0.0.0";
const current = versionOf(readFileSync("shared/brand.ts", "utf8"));
const next = versionOf(git("show", `${target}:shared/brand.ts`));
const cmp = (a, b) => {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};
console.log(`Your copy: ${current}. ${ref}: ${next}.`);
if (cmp(next, current) < 0 && !FORCE) die(`${ref} (${next}) is older than your copy (${current}). Nothing changed. Pass --force to go back anyway.`);
if (cmp(next, current) === 0 && ref !== "main" && !FORCE) {
  // A fresh copy from the Deploy button still has AgentOTP's own Dependabot config: drop it even with no update
  if (existsSync(".github/dependabot.yml")) {
    git("rm", "-q", "--", ".github/dependabot.yml");
    if (MESSAGE_FILE) writeFileSync(MESSAGE_FILE, "Remove AgentOTP's own Dependabot config\n\nUpdates come from the Update AgentOTP workflow instead.\n");
    console.log(`You already run ${current}. Staged only the removal of .github/dependabot.yml (it is for the AgentOTP project itself).`);
  } else console.log(`Your repository already has ${current}. Nothing to do. If /healthz on your site shows an older version, the last Cloudflare build failed: open it under Workers & Pages > your Worker > Deployments > View build history and press Retry build.`);
  process.exit(0);
}

// JSON with comments and trailing commas (wrangler.jsonc)
function parseJsonc(text) {
  let out = "", i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[\]}])/g, "$1"));
}

/** Upstream config, with this deployment's own name, vars, routes and resource ids */
function mergeWrangler(mine, up) {
  const out = structuredClone(up);
  for (const k of ["name", "account_id", "routes", "route", "workers_dev", "preview_urls", "keep_vars"]) {
    if (k in mine) out[k] = mine[k];
  }
  out.vars = { ...(up.vars || {}), ...(mine.vars || {}) };
  const ids = { d1_databases: ["database_id", "database_name", "preview_database_id"], kv_namespaces: ["id", "preview_id"] };
  for (const [list, keys] of Object.entries(ids)) {
    const theirs = mine[list] || [];
    out[list] = (up[list] || []).map((b) => {
      const m = theirs.find((x) => x.binding === b.binding);
      const merged = { ...b };
      if (m) for (const k of keys) if (k in m) merged[k] = m[k];
      return merged;
    });
    // bindings you added yourself stay
    for (const m of theirs) if (!out[list].some((b) => b.binding === m.binding)) out[list].push(m);
  }
  return out;
}

const mineConfig = parseJsonc(readFileSync("wrangler.jsonc", "utf8"));
const upConfig = parseJsonc(git("show", `${target}:wrangler.jsonc`));

const keep = (p) => p.startsWith(".github/workflows/");
const ls = (rev) => new Set(git("ls-tree", "-r", "--name-only", rev).split("\n").filter(Boolean));
const upstreamFiles = ls(target);
const removed = [...ls("HEAD")].filter((p) => !keep(p) && !upstreamFiles.has(p));
if (removed.length) git("rm", "-q", "--", ...removed);
git("checkout", target, "--", ".", ":(exclude).github/workflows");
if (existsSync(".github/dependabot.yml")) git("rm", "-q", "--", ".github/dependabot.yml");

writeFileSync("wrangler.jsonc",
  "// Your deployment's config: AgentOTP's wrangler.jsonc with your Worker name, vars, routes and resource ids.\n" +
  "// scripts/update-from-upstream.mjs rewrites it on every update and keeps those values.\n" +
  JSON.stringify(mergeWrangler(mineConfig, upConfig), null, 2) + "\n");
git("add", "-A");

const changed = git("diff", "--cached", "--name-only").split("\n").filter(Boolean);
const message = `Update AgentOTP to ${next} (${ref}, ${target.slice(0, 7)})\n\nFrom ${UPSTREAM}. ${changed.length} files changed.\n`;
if (MESSAGE_FILE) writeFileSync(MESSAGE_FILE, message);
console.log(changed.length
  ? `Staged ${changed.length} changed files: ${current} → ${next}. Commit and push to main; Cloudflare redeploys and applies new database migrations.`
  : "No file changes.");
