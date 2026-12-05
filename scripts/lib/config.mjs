// Shared helpers for scripts that talk to a deployed instance.
// The public wrangler.jsonc has no account-specific ids; an owner's wrangler.prod.jsonc (gitignored)
// is merged over it into wrangler.prod.generated.json (also gitignored), which remote commands use via --config.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASE = join(ROOT, "wrangler.jsonc");
const OVERLAY = join(ROOT, process.env.AGENTOTP_OVERLAY || "wrangler.prod.jsonc");
// Must sit at the repo root so relative paths (main, migrations_dir, $schema) still resolve
export const MERGED = join(ROOT, "wrangler.prod.generated.json");

/** JSON with // and /* comments and trailing commas */
export function parseJsonc(text) {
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

const keyOf = (item) => item && typeof item === "object" ? item.binding ?? item.name : undefined;

/** Objects merge; arrays of bindings merge by binding/name; anything else is replaced */
export function merge(base, over) {
  if (Array.isArray(base) && Array.isArray(over) && over.every((x) => keyOf(x) !== undefined)) {
    const out = base.map((b) => {
      const o = over.find((x) => keyOf(x) === keyOf(b));
      return o ? merge(b, o) : b;
    });
    for (const o of over) if (!base.some((b) => keyOf(b) === keyOf(o))) out.push(o);
    return out;
  }
  if (base && over && typeof base === "object" && typeof over === "object" && !Array.isArray(base) && !Array.isArray(over)) {
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = k in base ? merge(base[k], v) : v;
    return out;
  }
  return over;
}

export const hasOverlay = () => existsSync(OVERLAY);

/** Writes the merged config (when an overlay exists) and returns it */
export function loadConfig() {
  const base = parseJsonc(readFileSync(BASE, "utf8"));
  if (!hasOverlay()) return { config: base, path: BASE };
  const config = merge(base, parseJsonc(readFileSync(OVERLAY, "utf8")));
  mkdirSync(dirname(MERGED), { recursive: true });
  writeFileSync(MERGED, JSON.stringify(config, null, 2) + "\n");
  return { config, path: MERGED };
}

/** Extra wrangler arguments for remote commands */
export function wranglerConfigArgs() {
  const { path } = loadConfig();
  return ["--config", relative(process.cwd(), path) || path];
}

/** Runs the project's wrangler with node directly: no shell, so arguments with spaces stay intact on every OS */
export function wrangler(args, opts = {}) {
  return execFileSync(process.execPath, [join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js"), ...args], opts);
}

/** Instance URL: $ORIGIN, else vars.ORIGIN from the (merged) config */
export function instanceOrigin() {
  const origin = process.env.ORIGIN || loadConfig().config.vars?.ORIGIN;
  if (!origin) {
    console.error("Set ORIGIN=https://your-instance.example or put vars.ORIGIN in wrangler.prod.jsonc");
    process.exit(1);
  }
  return origin.replace(/\/+$/, "");
}

// For shell scripts: `node scripts/lib/config.mjs args` prints the --config arguments
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === "args") {
  console.log(wranglerConfigArgs().join(" "));
}
