import { useEffect, useState } from "react";
import { Copy, Fingerprint, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage, guessDeviceName, registerWithInvite } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { VaultShell } from "./Login";
import { Dial } from "@/components/Dial";
import { APP_NAME } from "@shared/brand";
import { inAppBrowser } from "@/lib/browser";
import { useT } from "@/i18n";
import { inviteMsgs } from "@/i18n/invite";

interface InviteInfo {
  kind: "join" | "recovery";
  role: string;
  note: string | null;
  display_name: string | null;
}

export function InvitePage({ onDone }: { onDone: () => Promise<void> }) {
  const { navigate } = useRouter();
  const t = useT(inviteMsgs);
  // token 放在 # 後面：不會出現在伺服器紀錄、也不會被當成 Referer 送出
  const [token] = useState(() => location.hash.slice(1));
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [canceled, setCanceled] = useState(false);

  useEffect(() => {
    if (!token) { setErr(t.incomplete); return; }
    api<InviteInfo>("POST", "/auth/invite/check", { token }).then((i) => {
      setInfo(i);
      if (i.display_name) setName(i.display_name);
    }).catch((e) => setErr((e as { code?: string })?.code === "invite_used" ? "used" : errorMessage(e)));
  }, [token]);

  const submit = async () => {
    setBusy(true);
    try {
      await registerWithInvite(token, name.trim(), guessDeviceName());
      history.replaceState(null, "", "/");
      await onDone();
      navigate("/", true);
      toast.success(t.done);
    } catch (e) {
      const err = e as Error;
      if (err?.name === "NotAllowedError") setCanceled(true);
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const iab = inAppBrowser();
  const copyLink = () => navigator.clipboard.writeText(location.href).then(() => toast.success(t.linkCopied), () => toast.error(location.href));
  return (
    <VaultShell>
      <div className="flex flex-col items-center pt-6 text-center">
        <Dial size={150} spin={!busy} />
      </div>
      <div className="mt-8 flex flex-1 flex-col">
        {err ? (
          <>
            <h1 className="text-2xl font-bold">{err === "used" ? t.usedTitle : t.badLink}</h1>
            <p className="mt-2 text-muted-foreground">{err === "used" ? t.usedDesc : <>{err}{t.askNew}</>}</p>
            <Button variant="outline" className="mt-8" onClick={() => navigate("/", true)}>{t.back}</Button>
          </>
        ) : !info ? (
          <Loader2 className="mx-auto mt-10 size-6 animate-spin text-muted-foreground" />
        ) : (
          <>
            <h1 className="text-[28px] font-bold leading-tight tracking-tight">
              {info.kind === "recovery" ? t.recoveryTitle(info.display_name) : t.welcome(APP_NAME)}
            </h1>
            <p className="mt-3 text-[15px] text-muted-foreground">
              {info.kind === "recovery"
                ? t.recoveryDesc
                : t.joinDesc}
            </p>
            {iab && (
              <p className="mt-4 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">
                {t.inAppA(iab)}<b>{t.inAppB}</b>{t.inAppC}
              </p>
            )}
            {info.kind === "join" && (
              <div className="mt-8 space-y-2">
                <Label htmlFor="name">{t.yourName}</Label>
                <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t.namePlaceholder} maxLength={40} autoFocus className="h-12 rounded-xl text-base" />
              </div>
            )}
            {iab ? (
              <Button size="lg" onClick={copyLink} className="mt-8 h-14 w-full rounded-2xl text-base font-semibold"><Copy className="size-5" /> {t.copyLink}</Button>
            ) : (
            <Button size="lg" onClick={submit} disabled={busy || (info.kind === "join" && !name.trim())}
              className="mt-8 h-14 w-full rounded-2xl bg-brass text-base font-semibold text-ink hover:bg-brass/90">
              {busy ? <Loader2 className="animate-spin" /> : <Fingerprint className="size-5" />}
              {t.create}
            </Button>
            )}
            {canceled && (
              <div className="mt-4 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">
                <p className="font-semibold">{t.managerTitle}</p>
                <p className="mt-1 text-muted-foreground">
                  {t.managerA}<span className="font-mono text-xs text-foreground">{location.host}</span>{t.managerB}
                </p>
              </div>
            )}
            {!/iPhone|iPad|Android/.test(navigator.userAgent) && (
              <p className="mt-3 text-center text-xs text-muted-foreground">
                {t.desktopTip}
              </p>
            )}
          </>
        )}
      </div>
    </VaultShell>
  );
}
