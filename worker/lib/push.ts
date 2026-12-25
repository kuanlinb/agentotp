import { buildPushPayload } from "@block65/webcrypto-web-push";
import type { Env } from "../env";
import { getVapid } from "./vapid";
import { pushText, toLocale } from "../i18n/push";

export interface PushNote {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

/** 通知內容：固定文字，或依收件人語言產生文字的函式 */
export type PushContent = PushNote | ((t: ReturnType<typeof pushText>) => PushNote);

/** push_subs 的一列 */
export interface PushSub { id: string; endpoint: string; p256dh: string; auth: string; failures: number; ua: string | null }

export interface PushResult { id: string; ua: string | null; status: number | "error"; ok: boolean }

/**
 * 推播給使用者所有已訂閱的裝置。
 * 只有推播服務明確回 404/410（訂閱已失效）才刪除；401/403 多半是伺服器設定（VAPID）問題，
 * 刪掉會讓所有 iPhone 悄悄消失，所以只記錄錯誤、保留訂閱。
 * subs：改送給這幾台（復原時剛取消訂閱的舊裝置）。
 */
export async function notifyUser(env: Env, userId: string, content: PushContent, subs?: PushSub[]): Promise<PushResult[]> {
  const vapid = await getVapid(env);
  if (!vapid) return [];
  let note: PushNote;
  if (typeof content === "function") {
    const u = await env.DB.prepare(`SELECT locale FROM users WHERE id = ?`).bind(userId).first<{ locale: string | null }>().catch(() => null);
    note = content(pushText(toLocale(u?.locale)));
  } else note = content;
  const results = subs ?? (await env.DB.prepare(`SELECT * FROM push_subs WHERE user_id = ?`).bind(userId).all<PushSub>()).results;
  return Promise.all(results.map(async (s): Promise<PushResult> => {
    try {
      const payload = await buildPushPayload(
        { data: JSON.stringify(note), options: { ttl: 300, urgency: "high", topic: note.tag?.slice(0, 32) } },
        { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
        vapid,
      );
      const res = await fetch(s.endpoint, payload);
      if (res.status === 404 || res.status === 410) {
        await env.DB.prepare(`DELETE FROM push_subs WHERE id = ?`).bind(s.id).run();
      } else if (!res.ok) {
        console.error("push rejected", s.id, res.status, (await res.text().catch(() => "")).slice(0, 200));
        await env.DB.prepare(`UPDATE push_subs SET failures = failures + 1 WHERE id = ?`).bind(s.id).run();
      } else if (s.failures) {
        await env.DB.prepare(`UPDATE push_subs SET failures = 0 WHERE id = ?`).bind(s.id).run();
      }
      return { id: s.id, ua: s.ua, status: res.status, ok: res.ok };
    } catch (e) {
      console.error("push failed", s.id, (e as Error).message);
      return { id: s.id, ua: s.ua, status: "error", ok: false };
    }
  }));
}
