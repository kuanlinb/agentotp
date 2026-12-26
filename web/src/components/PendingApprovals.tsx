// 待核准的 AI 要求：每一頁上方都顯示，不只在保險箱頁
import { useCallback, useEffect, useState } from "react";
import { BellRing } from "lucide-react";
import { api } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { useT } from "@/i18n";
import { vaultMsgs } from "@/i18n/vault";
import { approveMsgs } from "@/i18n/approve";

interface Pending { id: string; issuer: string; connection_name: string; reason: string | null }

export function PendingApprovals() {
  const t = useT(vaultMsgs);
  const ta = useT(approveMsgs);
  const { navigate, path } = useRouter();
  const [pending, setPending] = useState<Pending[]>([]);

  const load = useCallback(async () => {
    const r = await api<{ approvals: Pending[] }>("GET", "/app-api/approvals").catch(() => null);
    if (!r) return;
    setPending(r.approvals);
    // 主畫面 App 圖示上顯示待核准數量（支援的瀏覽器才有）
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    (r.approvals.length ? nav.setAppBadge?.(r.approvals.length) : nav.clearAppBadge?.())?.catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVis); };
  }, [load, path]);

  if (!pending.length) return null;
  return (
    <div className="mb-4 space-y-3">
      {pending.map((p) => (
        <button key={p.id} onClick={() => navigate(`/approve/${p.id}`)}
          className="flex w-full items-center gap-3 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-left">
          <BellRing className="size-5 shrink-0 text-warning" />
          <span className="min-w-0 text-sm">
            <b>{p.connection_name}</b>{t.pendingMid}{p.issuer}{t.pendingAfter}
            {/* 同一個連線可能有好幾個要求在等，靠理由分辨。AI 寫的字：標明來源 */}
            {p.reason && <span className="mt-1 block break-words text-muted-foreground">{ta.reason} {ta.quote(p.reason)}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}
