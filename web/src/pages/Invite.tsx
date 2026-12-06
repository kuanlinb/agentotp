import { useEffect, useState } from "react";
import { BellRing, CircleCheck, Copy, Fingerprint, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage, guessDeviceName, registerWithDeviceLink, registerWithInvite } from "@/lib/api";
import { isIOS, isStandalone } from "@/lib/push";
import { useRouter } from "@/lib/router";
import { VaultShell } from "./Login";
import { Dial } from "@/components/Dial";
import { APP_NAME } from "@shared/brand";
import { inAppBrowser } from "@/lib/browser";
import { useT } from "@/i18n";
import { inviteMsgs } from "@/i18n/invite";

/** worker/routes/setup.ts 首次設定時給管理員邀請的備註 */
const SETUP_NOTE = "First-time setup";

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
      // 管理員建立邀請時填的備註通常就是對方的名字：先幫他填好，可以改（首次設定的邀請備註不是名字）
      else if (i.kind === "join" && i.note && i.note !== SETUP_NOTE) setName(i.note.trim().slice(0, 40));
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
            {canceled && <CanceledHelp />}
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

/** Passkey 視窗被取消：多半是按錯，或跳出的是密碼管理器 */
function CanceledHelp() {
  const t = useT(inviteMsgs);
  return (
    <div className="mt-4 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">
      <p className="font-semibold">{t.managerTitle}</p>
      <p className="mt-1 text-muted-foreground">
        {t.managerA}<span className="font-mono text-xs text-foreground">{location.host}</span>{t.managerB}
      </p>
    </div>
  );
}

/** 用另一台已登入裝置產生的 QR code（/add-device#token）把這台裝置加到同一個使用者 */
export function AddDevicePage({ onDone }: { onDone: () => Promise<void> }) {
  const { navigate } = useRouter();
  const t = useT(inviteMsgs);
  const [token] = useState(() => location.hash.slice(1));
  const [name, setName] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [canceled, setCanceled] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) { setErr(t.deviceBadDesc); return; }
    api<{ display_name: string }>("POST", "/auth/device-link/check", { token })
      .then((r) => setName(r.display_name))
      .catch((e) => setErr((e as { code?: string })?.code === "invalid_device_link" ? t.deviceBadDesc : errorMessage(e)));
  }, [token]);

  const submit = async () => {
    setBusy(true);
    setCanceled(false);
    try {
      await registerWithDeviceLink(token, guessDeviceName());
      // 網址裡的 token 用掉了，不要留在瀏覽紀錄
      history.replaceState(null, "", "/add-device");
      setDone(true);
    } catch (e) {
      const er = e as Error;
      if (er?.name === "NotAllowedError") setCanceled(true);
      if ((e as { code?: string })?.code === "invalid_device_link") setErr(t.deviceBadDesc);
      else toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    await onDone();
    navigate(iosNeedsHome ? "/" : "/settings", true);
  };

  const iab = inAppBrowser();
  const copyLink = () => navigator.clipboard.writeText(location.href).then(() => toast.success(t.linkCopied), () => toast.error(location.href));
  const iosNeedsHome = isIOS() && !isStandalone();
  return (
    <VaultShell>
      <div className="flex flex-col items-center pt-6 text-center">
        <Dial size={150} spin={!busy && !done} />
      </div>
      <div className="mt-8 flex flex-1 flex-col">
        {err ? (
          <>
            <h1 className="text-2xl font-bold">{t.deviceBadTitle}</h1>
            <p className="mt-2 text-muted-foreground">{err}</p>
            <Button variant="outline" className="mt-8" onClick={() => navigate("/", true)}>{t.back}</Button>
          </>
        ) : done ? (
          <>
            <h1 className="flex items-center gap-2 text-[28px] font-bold leading-tight tracking-tight">
              <CircleCheck className="size-7 shrink-0 text-success" />{t.deviceDoneTitle}
            </h1>
            <p className="mt-3 text-[15px] text-muted-foreground">{t.deviceDoneDesc}</p>
            <div className="mt-4 flex gap-3 rounded-2xl border bg-card p-4 text-sm shadow-sm">
              <BellRing className="mt-0.5 size-5 shrink-0 text-brass" />
              <p>{iosNeedsHome ? t.deviceIosSteps : t.deviceOtherSteps}</p>
            </div>
            {/* iPhone 還沒加到主畫面時，在 Safari 裡打開設定也開不了通知，所以只留次要按鈕 */}
            <Button size="lg" variant={iosNeedsHome ? "outline" : "default"} onClick={finish}
              className="mt-8 h-14 w-full rounded-2xl text-base font-semibold">{iosNeedsHome ? t.deviceContinueIos : t.deviceContinue}</Button>
          </>
        ) : name === null ? (
          <Loader2 className="mx-auto mt-10 size-6 animate-spin text-muted-foreground" />
        ) : (
          <>
            <h1 className="text-[28px] font-bold leading-tight tracking-tight">{t.deviceTitle}</h1>
            <p className="mt-3 text-[15px] text-muted-foreground">{t.deviceDesc(name)}</p>
            {iab && (
              <p className="mt-4 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">{t.inAppA(iab)}</p>
            )}
            {iab ? (
              <Button size="lg" onClick={copyLink} className="mt-8 h-14 w-full rounded-2xl text-base font-semibold"><Copy className="size-5" /> {t.copyLink}</Button>
            ) : (
              <Button size="lg" onClick={submit} disabled={busy}
                className="mt-8 h-auto min-h-14 w-full whitespace-normal rounded-2xl bg-brass py-3 text-base font-semibold text-ink hover:bg-brass/90">
                {busy ? <Loader2 className="animate-spin" /> : <Fingerprint className="size-5" />}
                {t.deviceBtn}
              </Button>
            )}
            {canceled && <CanceledHelp />}
          </>
        )}
      </div>
    </VaultShell>
  );
}
