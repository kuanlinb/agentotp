// 只在本機測試（TEST_MODE=1）開放：建立邀請，讓自動化測試能從零開始。正式環境一律 404。
import { Hono } from "hono";
import type { AppEnv } from "./session";
import { b64url, now, randomBytes, randomId, sha256hex } from "../lib/util";

export const testRoutes = new Hono<AppEnv>();

testRoutes.use("*", async (c, next) => {
  const host = new URL(c.req.url).hostname;
  if (c.env.TEST_MODE !== "1" || !["localhost", "127.0.0.1"].includes(host)) return c.notFound();
  await next();
});

testRoutes.post("/expire-sudo", async (c) => {
  await c.env.DB.prepare(`UPDATE sessions SET reauth_at = 0`).run();
  return c.json({ ok: true });
});

testRoutes.post("/invite", async (c) => {
  const body = await c.req.json<{ role?: "admin" | "user"; kind?: "join" | "recovery"; target_user_id?: string }>().catch(() => ({} as any));
  const token = b64url(randomBytes(24));
  await c.env.DB.prepare(
    `INSERT INTO invites (id, token_hash, kind, role, target_user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(randomId(), await sha256hex(token), body.kind || "join", body.role || "user", body.target_user_id || null, now(), now() + 3600).run();
  return c.json({ token, url: `${c.env.ORIGIN}/invite#${token}` });
});
