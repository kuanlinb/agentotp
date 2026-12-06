import { useEffect, useState } from "react";
import { ArrowLeft, Ban, Bot, Fingerprint, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { dateTime } from "@/lib/time";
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
}

type Decision = "approve" | "deny" | "deny_revoke";

export function ApprovePage({ id }: { id: string }) {
  const t = useT(approveMsgs);
  const { navigate } = useRouter();
  const [a, setA] = useState<Approval | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<Decision | null>(null);
  const [grant, setGrant] = useState("0");

  useEffect(() => {
    api<{ approval: Approval }>("GET", `/app-api/approvals/${id}`).then((r) => setA(r.approval)).catch((e) => setErr(errorMessage(e)));
  }, [id]);

  const decide = async (decision: Decision) => {
    if (decision === "deny_revoke" && !confirm(t.denyRevokeConfirm)) return;
    setBusy(decision);
    try {
      await api("POST", `/app-api/approvals/${id}`, { decision, ...(decision === "approve" && { grant_seconds: Number(grant) }) });
      toast.success(decision === "approve" ? t.approvedToast : decision === "deny" ? t.deniedToast : t.revokedToast);
      navigate("/", true);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const expired = a && (a.status !== "pending" || a.expires_at < Date.now() / 1000);
  const durations = [
    { value: "0", label: t.durOnce }, { value: "900", label: t.dur15m }, { value: "3600", label: t.dur1h },
    { value: "28800", label: t.dur8h }, { value: "315360000", label: t.durForever },
  ];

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
          <div className="mt-6 space-y-2 rounded-2xl border bg-card p-4 text-sm">
            <Item k={t.account} v={`${a.issuer}${a.label ? ` · ${a.label}` : ""}`} />
            <Item k={t.requester} v={t.requesterValue(a.connection_name, a.requester, a.kind === "oauth")} />
            <Item k={t.time} v={dateTime(a.created_at)} />
            {a.ip && <Item k={t.ip} v={a.ip} />}
          </div>
          {a.reason && (
            // AI 寫的字：框起來、標明來源，不當成網站自己的說明
            <figure className="mt-3 rounded-2xl border border-dashed p-4 text-sm">
              <figcaption className="text-muted-foreground">{t.reason}</figcaption>
              <blockquote className="mt-1 break-words font-medium" data-testid="approval-reason">"{a.reason}"</blockquote>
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
                <div role="radiogroup" aria-labelledby="grant-label" className="grid grid-cols-5 gap-1 rounded-xl bg-muted p-1">
                  {durations.map((d) => (
                    <button key={d.value} type="button" role="radio" aria-checked={grant === d.value} onClick={() => setGrant(d.value)}
                      className={"rounded-lg px-1 py-2 text-xs font-medium transition-colors sm:text-sm " + (grant === d.value ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                      {d.label}
                    </button>
                  ))}
                </div>
                {grant !== "0" && <p className="text-xs text-muted-foreground">{t.grantHint}</p>}
              </div>
              <div className="mt-5 grid grid-cols-2 gap-3">
                <Button variant="outline" size="lg" className="h-14 rounded-2xl" disabled={!!busy} onClick={() => decide("deny")}>
                  {busy === "deny" ? <Loader2 className="animate-spin" /> : <X />} {t.deny}
                </Button>
                <Button size="lg" className="h-14 rounded-2xl" disabled={!!busy} onClick={() => decide("approve")}>
                  {busy === "approve" ? <Loader2 className="animate-spin" /> : <Fingerprint />} {t.allowFor(durations.find((d) => d.value === grant)!.label)}
                </Button>
              </div>
              <Button variant="ghost" className="mt-2 text-destructive" disabled={!!busy} onClick={() => decide("deny_revoke")}>
                {busy === "deny_revoke" ? <Loader2 className="animate-spin" /> : <Ban />} {t.denyRevoke}
              </Button>
            </>
          )}
          <Button variant="ghost" className="mt-4" onClick={() => navigate("/")}><ArrowLeft /> {expired ? t.toVault : t.back}</Button>
        </>
      )}
    </div>
  );
}

function Item({ k, v }: { k: string; v: string }) {
  return <div className="flex gap-3"><span className="w-16 shrink-0 text-muted-foreground">{k}</span><span className="min-w-0 break-words font-medium">{v}</span></div>;
}
