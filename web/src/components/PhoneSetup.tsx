import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Check, CircleCheck, Copy, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, apiNoReauth, errorMessage } from "@/lib/api";
import { useT } from "@/i18n";
import { phoneSetupMsgs } from "@/i18n/phoneSetup";

type Phase = "making" | "ready" | "expired" | "failed" | "done";

const passkeyCount = () => apiNoReauth<{ passkeys: unknown[] }>("GET", "/app-api/passkeys").then((r) => r.passkeys.length);

/**
 * 「設定手機」：在已登入的裝置（通常是電腦）產生一次性連結的 QR code，用手機掃描後在手機上建立 Passkey。
 * 產生連結前會先確認身分（Face ID / Windows Hello）；視窗開著時每幾秒看一次 Passkey 數量，手機加好就顯示完成。
 */
export function PhoneSetupDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; onAdded?: () => void }) {
  const t = useT(phoneSetupMsgs);
  const [phase, setPhase] = useState<Phase>("making");
  const [url, setUrl] = useState("");
  const [qr, setQr] = useState("");
  const [expiresAt, setExpiresAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const startCount = useRef(0);
  const run = useRef(0);
  // 父層（保險箱）每秒都會重畫，給的 onAdded 每次都是新的；放進 ref，下面的計時器才不會一直重來
  const onAddedRef = useRef(onAdded);
  onAddedRef.current = onAdded;

  const make = useCallback(async () => {
    const my = ++run.current;
    setPhase("making");
    setError("");
    try {
      startCount.current = await passkeyCount();
      const r = await api<{ url: string; expires_in: number }>("POST", "/auth/device-link");
      const img = await QRCode.toDataURL(r.url, { margin: 1, width: 480 });
      if (my !== run.current) return;
      setUrl(r.url);
      setQr(img);
      setExpiresAt(Date.now() + r.expires_in * 1000);
      setPhase("ready");
    } catch (e) {
      if (my !== run.current) return;
      setError(errorMessage(e));
      setPhase("failed");
    }
  }, []);

  useEffect(() => {
    if (open) make();
    else run.current++;
  }, [open, make]);

  // 倒數，並且看手機是不是已經加好了
  useEffect(() => {
    if (!open || phase !== "ready") return;
    let polls = 0;
    const timer = setInterval(async () => {
      const n = Date.now();
      setNow(n);
      if (n >= expiresAt) { setPhase("expired"); return; }
      if (++polls % 3) return;
      const count = await passkeyCount().catch(() => startCount.current);
      if (count > startCount.current) { setPhase("done"); onAddedRef.current?.(); }
    }, 1000);
    return () => clearInterval(timer);
  }, [open, phase, expiresAt]);

  const close = (o: boolean) => {
    // 沒用到的連結關掉視窗就作廢
    if (!o && phase !== "done") apiNoReauth("POST", "/auth/device-link/cancel").catch(() => {});
    onOpenChange(o);
  };

  const minutes = Math.max(1, Math.ceil((expiresAt - now) / 60000));

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{phase === "done" ? t.doneTitle : t.title}</DialogTitle>
          <DialogDescription>{phase === "done" ? t.doneDesc : t.desc}</DialogDescription>
        </DialogHeader>
        {phase === "making" && (
          <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t.making}</p>
        )}
        {phase === "failed" && (
          <div className="space-y-3 text-center">
            <p role="alert" className="text-sm text-destructive">{t.failed}: {error}</p>
            <Button variant="outline" onClick={make}><RefreshCw /> {t.retry}</Button>
          </div>
        )}
        {(phase === "ready" || phase === "expired") && (
          <>
            <div className="rounded-2xl border p-4 text-center">
              {phase === "ready" ? (
                <img src={qr} alt={t.qrAlt} className="mx-auto size-52 rounded-lg bg-white p-1" />
              ) : (
                <div className="mx-auto flex size-52 flex-col items-center justify-center gap-3 rounded-lg bg-muted text-sm text-muted-foreground">
                  {t.expired}
                  <Button variant="outline" size="sm" onClick={make}><RefreshCw /> {t.newCode}</Button>
                </div>
              )}
              <p className="mt-3 flex items-center justify-center gap-2 text-xs text-muted-foreground" role="status">
                {phase === "ready" && <><Loader2 className="size-3 animate-spin" />{t.waiting} · {t.expires(minutes)}</>}
              </p>
            </div>
            <ol className="list-decimal space-y-1.5 pl-5 text-sm">
              <li>{t.step1}</li>
              <li>{t.step2}</li>
              <li>{t.step3}</li>
            </ol>
            {phase === "ready" && (
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">{t.linkLabel}</p>
                <div className="mt-1 flex min-w-0 items-center gap-1 rounded-xl bg-muted">
                  <code className="min-w-0 flex-1 truncate px-3 py-2 font-mono text-xs">{url}</code>
                  <Button variant="ghost" size="icon" aria-label={copied ? t.copied : t.copy}
                    onClick={() => navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>
                    {copied ? <Check className="text-success" /> : <Copy />}
                  </Button>
                </div>
              </div>
            )}
            <p className="text-xs text-muted-foreground">{t.synced}</p>
          </>
        )}
        {phase === "done" && (
          <div className="space-y-4 text-center">
            <CircleCheck className="mx-auto size-12 text-success" />
            <Button className="w-full" onClick={() => close(false)}>{t.close}</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
