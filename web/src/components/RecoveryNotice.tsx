// 用復原連結登入後的一次性提醒：舊裝置已經登出，但 AI 連線還能用
import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { useT } from "@/i18n";
import { appMsgs } from "@/i18n/app";

export function RecoveryNotice({ connections, onDone }: { connections: number; onDone: () => Promise<void> }) {
  const t = useT(appMsgs);
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const act = async (path: string, done?: string) => {
    setBusy(true);
    try {
      await api("POST", path);
      if (done) toast.success(done);
      await onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="recovery-notice" className="mb-4 rounded-2xl border border-warning/40 bg-warning/10 p-4">
      <h2 id="recovery-notice" className="flex items-center gap-2 text-sm font-semibold"><ShieldAlert className="size-5 shrink-0 text-warning" />{t.recoveredTitle(connections)}</h2>
      <p className="mt-1 text-sm">{t.recoveredDesc}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="destructive" disabled={busy}
          onClick={() => confirm(t.revokeAllConfirm) && act("/app-api/connections/revoke-all", t.revokedAll)}>{t.revokeAll}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => navigate("/agents")}>{t.reviewConnections}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => act("/app-api/me/recovery-notice/dismiss")}>{t.keepAll}</Button>
      </div>
    </section>
  );
}
