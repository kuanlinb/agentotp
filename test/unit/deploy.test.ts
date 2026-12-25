// npm run deploy：migration 失敗就不能部署，只有第一次部署（資料庫還不存在）例外。npx 換成假的，只記錄叫了什麼
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const NOT_FOUND = "\u001b[31m✘ \u001b[41;31m[\u001b[41;97mERROR\u001b[41;31m]\u001b[0m \u001b[1mCouldn't find a D1 DB named 'agentotp' (bound as 'DB') in\n  the API. Run 'wrangler d1 create agentotp' to create it.\u001b[0m";
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** 第一次套用 migration 時印出 error 並失敗 */
function deploy(error: string, db: Record<string, string> = { database_name: "agentotp" }) {
  const dir = mkdtempSync(join(tmpdir(), "agentotp-deploy-"));
  dirs.push(dir);
  for (const f of ["scripts/deploy.mjs", "scripts/lib/config.mjs"]) cpSync(f, join(dir, f));
  writeFileSync(join(dir, "wrangler.jsonc"), JSON.stringify({ name: "agentotp", d1_databases: [{ binding: "DB", ...db }] }));
  writeFileSync(join(dir, "error"), error);
  writeFileSync(join(dir, "npx"), `#!/bin/sh
cd "${dir}"
echo "$*" >> calls
case "$*" in *"migrations apply"*) if [ -s error ]; then cat error >&2; : > error; exit 1; fi;; esac
`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [join(dir, "scripts/deploy.mjs")], { encoding: "utf8", env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, WORKERS_CI: "" } });
  const calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map((l) => l.match(/migrations apply|vite build|wrangler deploy/)?.[0]);
  return { status: r.status, out: r.stdout + r.stderr, calls };
}

describe.skipIf(process.platform === "win32")("npm run deploy", () => {
  it("continues on a first deploy, where the database does not exist yet", () => {
    const r = deploy(NOT_FOUND);
    expect(r).toMatchObject({ status: 0, calls: ["migrations apply", "vite build", "wrangler deploy", "migrations apply"] });
    expect(r.out).not.toContain("ERROR");
  });
  it("stops at any other failed migration and says why", () => {
    for (const error of ["no such table: users", "Couldn't find a D1 DB named 'other' (bound as 'DB') in the API."]) {
      const r = deploy(error);
      expect(r, error).toMatchObject({ status: 1, calls: ["migrations apply"] });
      expect(r.out).toContain(error);
    }
  });
  it("a missing database is not a first deploy when the config names one by id, or has no name to look for", () => {
    expect(deploy(NOT_FOUND, { database_name: "agentotp", database_id: "x" }).calls).toEqual(["migrations apply"]);
    expect(deploy("Couldn't find an auto-provisioned D1 DB named 'agentotp-db' for binding 'DB'.", {}).calls).toEqual(["migrations apply"]);
  });
});
