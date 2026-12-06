import { useState } from "react";
import { Copy, Fingerprint, Link2, Loader2, MonitorSmartphone, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ApiError, errorMessage, loginWithPasskey } from "@/lib/api";
import { inAppBrowser, passkeySupported, unlockMethod } from "@/lib/browser";
import { isIOS } from "@/lib/push";
import { Link } from "@/lib/router";
import { InstallHint } from "@/components/InstallHint";
import { Dial } from "@/components/Dial";
import { APP_NAME } from "@shared/brand";
import { useT } from "@/i18n";
import { loginMsgs } from "@/i18n/login";

/** 登入、邀請、初次設定共用的外框（全站統一淺色） */
export function VaultShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-[radial-gradient(120%_70%_at_50%_0%,#dfe7f3_0%,var(--background)_60%)] text-foreground">
      <div className="mx-auto flex min-h-dvh max-w-sm flex-col px-6 pb-[max(env(safe-area-inset-bottom),1.5rem)] pt-[max(env(safe-area-inset-top),2rem)] sm:justify-center">
        {children}
      </div>
    </div>
  );
}

export function LoginPage({ onDone, recoverEnabled = false }: { onDone: () => Promise<void>; recoverEnabled?: boolean }) {
  const t = useT(loginMsgs);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const iab = inAppBrowser();
  const unlock = unlockMethod();
  const copyLink = () => navigator.clipboard.writeText(location.href).then(() => toast.success(t.linkCopied), () => toast.error(location.href));

  const login = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await loginWithPasskey();
      await onDone();
    } catch (e) {
      const err = e as Error;
      if (e instanceof ApiError) setProblem(errorMessage(e));
      else if (err?.name === "NotAllowedError" || err?.name === "AbortError") {
        setProblem(t.notSignedIn);
      } else setProblem(err?.message || t.loginFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <VaultShell>
      <div className="flex flex-1 flex-col items-center justify-center text-center sm:flex-none">
        <Dial size={200} />
        <h1 className="mt-8 text-[40px] font-bold leading-none tracking-tight">{APP_NAME}</h1>
        <p className="mt-3 text-[15px] text-muted-foreground">{t.tagline1}<br />{t.tagline2}</p>
      </div>
      <div className="h-8" />

      {iab ? (
        <div className="mb-4 flex gap-3 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" />
          <p>{t.inAppA(iab)}<b>{t.inAppB}</b>{t.inAppC}</p>
        </div>
      ) : !passkeySupported() ? (
        <p className="mb-4 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">{t.noPasskey}</p>
      ) : null}

      {iab ? (
        <Button size="lg" onClick={copyLink} className="h-14 w-full rounded-2xl text-base font-semibold"><Copy className="size-5" /> {t.copyLink}</Button>
      ) : (
      <Button size="lg" onClick={login} disabled={busy}
        className="h-auto min-h-14 w-full whitespace-normal rounded-2xl bg-brass py-3 text-base font-semibold text-ink shadow-[0_10px_30px_-10px_rgba(227,178,90,0.6)] hover:bg-brass/90">
        {busy ? <Loader2 className="animate-spin" /> : <Fingerprint className="size-5" />}
        {unlock.label}
      </Button>
      )}
      {unlock.hint && <p className="mt-3 text-center text-xs text-muted-foreground">{unlock.hint}</p>}

      {problem && <p role="alert" className="mt-3 text-center text-sm text-warning">{problem}</p>}

      <div className="mt-6 rounded-2xl border border-border bg-card/60 p-4 text-sm">
        <p className="flex items-center gap-2 font-semibold"><Link2 className="size-4 text-brass" /> {t.firstTime}</p>
        <p className="mt-1.5 text-muted-foreground">
          {t.firstDescA}<b className="text-foreground">{t.firstDescB}</b>{t.firstDescC}<span className="font-mono text-xs">#</span>{t.firstDescD}
        </p>
      </div>
      <div className="mt-3 rounded-2xl border border-border bg-card/60 p-4 text-sm">
        <p className="flex items-center gap-2 font-semibold"><MonitorSmartphone className="size-4 text-brass" /> {t.otherDevice}</p>
        <p className="mt-1.5 text-muted-foreground">{t.otherDeviceDesc}</p>
        {isIOS() && <p className="mt-2 text-muted-foreground">{t.iphoneSteps}</p>}
      </div>
      <p className="mt-4 text-center text-sm text-muted-foreground">{t.lostPasskey}</p>
      {recoverEnabled && (
        <p className="mt-2 text-center text-sm">
          <Link to="/recover" className="text-muted-foreground underline underline-offset-4 hover:text-foreground">{t.adminRecover}</Link>
        </p>
      )}
      {!iab && <div className="mt-4"><InstallHint /></div>}
    </VaultShell>
  );
}

/** 品牌標誌：和登入頁、邀請頁同一個保險箱轉盤（靜止不轉） */
export function Brand({ size = 40 }: { size?: number }) {
  return <Dial size={size} spin={false} />;
}
