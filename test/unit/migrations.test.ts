import { describe, expect, it, vi } from "vitest";
import { SCHEMA_PROBE } from "../../worker/lib/db";
import { MIGRATIONS, openDb } from "./instance";

vi.mock("@cloudflare/workers-oauth-provider", () => ({ authorizationErrorRedirect: () => "" }));

describe("migrations", () => {
  it("an app that was connected twice keeps its newest connection, and can still be reconnected by the previous Worker", () => {
    // 2.3.0 的資料：app 同時連接兩次留下 o2、o3，另有撤銷過的 o1、另一個 App 的 o4 和 API token c1
    const { sqlite, migrate } = openDb(MIGRATIONS.slice(0, 6));
    sqlite.exec(`INSERT INTO users (id, display_name, role, created_at) VALUES ('u1', 'A', 'admin', 1);
      INSERT INTO connections (id, user_id, kind, name, oauth_client_id, scope_all, created_at, revoked_at) VALUES
        ('c1', 'u1', 'token', 'agent', NULL, 1, 1, NULL), ('o1', 'u1', 'oauth', 'app', 'app', 1, 1, 2), ('o2', 'u1', 'oauth', 'app', 'app', 1, 2, NULL),
        ('o3', 'u1', 'oauth', 'app', 'app', 1, 2, NULL), ('o4', 'u1', 'oauth', 'other', 'other', 1, 1, NULL)`);
    migrate(MIGRATIONS.slice(6));
    const active = () => sqlite.prepare(`SELECT id FROM connections WHERE revoked_at IS NULL ORDER BY id`).all().map((x) => x.id);
    expect(active()).toEqual(["c1", "o3", "o4"]);
    // 套用 migration 之後、部署新程式之前，舊程式還會跑一陣子
    sqlite.exec(`UPDATE connections SET revoked_at = 9 WHERE user_id = 'u1' AND kind = 'oauth' AND oauth_client_id = 'app' AND revoked_at IS NULL`);
    const connect = sqlite.prepare(`INSERT INTO connections (id, user_id, kind, name, oauth_client_id, scope_all, created_at) VALUES (?, 'u1', 'oauth', 'app', 'app', 0, 9)`);
    connect.run("o5");
    expect(active()).toEqual(["c1", "o4", "o5"]);
    expect(() => connect.run("o6")).toThrow(/UNIQUE/);
  });
  it("the health check notices when the newest one is missing", () => {
    expect(() => openDb().sqlite.prepare(SCHEMA_PROBE).get()).not.toThrow();
    expect(() => openDb(MIGRATIONS.slice(0, -1)).sqlite.prepare(SCHEMA_PROBE).get()).toThrow();
  });
});
