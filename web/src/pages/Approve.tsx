import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Ban, Bot, Fingerprint, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMe } from "@/App";
import { api, errorMessage } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { dateTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { approveMsgs } from "@/i18n/approve";

interface Approval {
  id: string;
  status: string;
  created_at: number;
  expires_at: number;
  ip: string | null;
  reason: string | null;
  issuer: string;
  label: string;
  connection_name: string;
  requester: string;
  kind: string;
  /** 連線是看這頁的人自己的（單人使用時幾乎都是） */
  own_connection?: number | boolean;
}

type Decision = "approve" | "deny" | "deny_revoke";

/** 「以後都不用再問」：和伺服器的 GRANT_FOREVER 一樣（10 年） */
const FOREVER = "315360000";

/** 剩幾秒 → 1:45 */
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function ApprovePage({ id }: { id: string }) {
  const t = useT(approveMsgs);
  const { navigate } = useRouter();
  const { refresh } = useMe();
  const [a, setA] = useState<Approval | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<Decision | null>(null);
  const [grant, setGrant] = useState("0");
  const [confirmForever, setConfirmForever] = useState(false);
  const [nowS, setNowS] = useState(() => Date.now() / 1000);

  const load = useCallback(() => api<{ approval: Approval }>("GET", `/app-api/approvals/${id}`).then((r) => setA(r.approval)), [id]);
  useEffect(() => {
    load().catch((e) => setErr(errorMessage(e)));
  }, [load]);

  // 倒數每秒更新；過期後就停
  const pending = a?.status === "pending";
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNowS(Date.now() / 1000), 1000);
    // 可能已經在另一台裝置上按過了
    const poll = setInterval(() => { if (!busy && !document.hidden) load().catch(() => {}); }, 5000);
    return () => { clearInterval(timer); clearInterval(poll); };
  }, [pending, load, busy]);

  const decide = async (decision: Decision, grantSeconds = grant) => {
    // 只決定畫面上顯示的那一個要求
    if (a?.id !== id) return;
    if (decision === "deny_revoke" && !confirm(t.denyRevokeConfirm)) return;
    setBusy(decision);
    try {
      await api("POST", `/app-api/approvals/${id}`, { decision, ...(decision === "approve" && { grant_seconds: Number(grantSeconds) }) });
      toast.success(decision === "approve" ? t.approvedToast : decision === "deny" ? t.deniedToast : t.revokedToast);
      if (decision === "deny_revoke") refresh(); // 復原後的提醒要跟著少一個
      // 等 Face ID 的時候可能已經點了另一則通知：不要把那一頁關掉
      if (location.pathname === `/approve/${id}`) navigate("/", true);
    } catch (e) {
      toast.error(errorMessage(e));
      load().catch(() => {});
    } finally {
      setBusy(null);
      setConfirmForever(false);
    }
  };

  const left = a ? Math.max(0, Math.ceil(a.expires_at - nowS)) : 0;
  const expired = a && (a.status !== "pending" || left <= 0);
  const durations = [
    { value: "0", label: t.durOnce, under: t.underOnce, hint: t.hintOnce },
    { value: "900", label: t.dur15m, under: t.under15m, hint: t.hintFor },
    { value: "3600", label: t.dur1h, under: t.under1h, hint: t.hintFor },
    { value: "28800", label: t.dur8h, under: t.under8h, hint: t.hintFor },
  ];
  const chosen = durations.find((d) => d.value === grant) ?? durations[0];
  const account = a ? `${a.issuer}${a.label ? ` · ${a.label}` : ""}` : "";

  return (
    <div className="mx-auto flex min-h-[80dvh] max-w-sm flex-col justify-center">
      {err ? (
        <div className="text-center">
          <p className="text-muted-foreground">{err}</p>
          <Button variant="outline" className="mt-6" onClick={() => navigate("/")}>{t.toVault}</Button>
        </div>
      ) : !a ? (
        <Loader2 className="mx-auto size-6 animate-spin text-muted-foreground" />
      ) : (
        <>
          <div className="mx-auto flex size-16 items-center justify-center rounded-2xl bg-warning/15 text-warning"><Bot className="size-8" /></div>
          <h1 className="mt-5 text-center text-2xl font-bold">{t.title}</h1>
          {/* 剩多少時間：AI 只等這麼久，過了就要它重新要 */}
          {!expired && (
            <p className={cn("mt-2 text-center text-sm tabular-nums", left <= 30 ? "font-medium text-warning" : "text-muted-foreground")} data-testid="approval-countdown">
              {t.waiting(mmss(left))}
            </p>
          )}
          <div className="mt-5 space-y-2 rounded-2xl border bg-card p-4 text-sm">
            <Item k={t.account} v={account} />
            <Item k={t.requester} v={a.own_connection ? t.requesterOwn(a.connection_name, a.kind === "oauth") : t.requesterOther(a.connection_name, a.requester, a.kind === "oauth")} />
            <Item k={t.time} v={dateTime(a.created_at)} />
            {a.ip && <Item k={t.ip} v={a.ip} />}
          </div>
          {a.reason && (
            // AI 寫的字：框起來、標明來源，不當成網站自己的說明
            <figure className="mt-3 rounded-2xl border border-dashed p-4 text-sm">
              <figcaption className="text-muted-foreground">{t.reason}</figcaption>
              <blockquote className="mt-1 break-words font-medium" data-testid="approval-reason">{t.quote(a.reason)}</blockquote>
              <p className="mt-2 text-xs text-muted-foreground">{t.reasonNote}</p>
            </figure>
          )}
          {expired ? (
            <p className="mt-6 text-center text-muted-foreground">
              {a.status === "approved" || a.status === "consumed" ? t.alreadyApproved : a.status === "denied" ? t.alreadyDenied : t.expired}
            </p>
          ) : (
            <>
              <p className="mt-4 text-center text-sm text-muted-foreground">{t.warning}</p>
              <div className="mt-4 grid gap-1.5">
                <p className="text-sm font-medium" id="grant-label">{t.grantLabel}</p>
                <div role="radiogroup" aria-labelledby="grant-label" className="grid grid-cols-4 gap-1 rounded-xl bg-muted p-1">
                  {durations.map((d) => (
                    <button key={d.value} type="button" role="radio" aria-checked={grant === d.value} onClick={() => setGrant(d.value)}
                      className={"rounded-lg px-1 py-2 text-xs font-medium transition-colors sm:text-sm " + (grant === d.value ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                      {d.label}
                    </button>
                  ))}
                </div>
                {/* 永遠佔兩行高度：換選項時下面的按鈕不會移動，避免按錯 */}
                <p className="min-h-8 text-xs leading-4 text-muted-foreground" data-testid="grant-hint">{chosen.hint(a.issuer)}</p>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <Button variant="outline" size="lg" className="h-14 rounded-2xl" disabled={!!busy} onClick={() => decide("deny")}>
                  {busy === "deny" ? <Loader2 className="animate-spin" /> : <X />} {t.deny}
                </Button>
                <Button size="lg" className="h-14 flex-col gap-0 rounded-2xl" disabled={!!busy} onClick={() => decide("approve")} data-testid="approve-allow">
                  <span className="flex items-center gap-2">{busy === "approve" ? <Loader2 className="animate-spin" /> : <Fingerprint />} {t.allow}</span>
                  <span className="text-[11px] font-normal leading-tight opacity-85">{chosen.under}</span>
                </Button>
              </div>
              <div className="mt-4 flex flex-col items-center gap-1 border-t pt-3">
                <Button variant="ghost" size="sm" className="h-auto whitespace-normal py-2 text-muted-foreground" disabled={!!busy} onClick={() => setConfirmForever(true)}>
                  {t.foreverOpen}
                </Button>
                <p className="-mt-1 mb-1 text-center text-xs text-muted-foreground">{t.foreverNote}</p>
                <Button variant="ghost" size="sm" className="h-auto whitespace-normal py-2 text-destructive" disabled={!!busy} onClick={() => decide("deny_revoke")}>
                  {busy === "deny_revoke" ? <Loader2 className="animate-spin" /> : <Ban />} {t.denyRevoke}
                </Button>
              </div>
            </>
          )}
          <Button variant="ghost" className="mt-2" onClick={() => navigate("/")}><ArrowLeft /> {expired ? t.toVault : t.back}</Button>

          {/* 「以後都不用再問」影響很大：另開一步，講清楚後果再確認 */}
          <Dialog open={confirmForever} onOpenChange={(o) => !o && !busy && setConfirmForever(false)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t.foreverTitle}</DialogTitle>
                <DialogDescription>{t.foreverDesc(a.connection_name, a.issuer)}</DialogDescription>
              </DialogHeader>
              <p className="text-sm text-muted-foreground">{t.foreverUndo}</p>
              <DialogFooter className="gap-2">
                <Button variant="outline" disabled={!!busy} onClick={() => setConfirmForever(false)}>{t.cancel}</Button>
                <Button disabled={!!busy || !!expired} onClick={() => decide("approve", FOREVER)}>
                  {busy === "approve" ? <Loader2 className="animate-spin" /> : <Fingerprint />} {t.foreverConfirm}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  );
}

function Item({ k, v }: { k: string; v: string }) {
  return <div className="flex gap-3"><span className="w-24 shrink-0 text-muted-foreground">{k}</span><span className="min-w-0 break-words font-medium">{v}</span></div>;
}
