import { useState } from "react";
import { Share, SquarePlus, X } from "lucide-react";
import { isIOS, isStandalone } from "@/lib/push";
import { APP_NAME } from "@shared/brand";
import { useT } from "@/i18n";
import { installHintMsgs } from "@/i18n/installHint";

/** iPhone / iPad 上提示「加入主畫面」（加了才收得到推播） */
export function InstallHint({ dismissible = false }: { dismissible?: boolean }) {
  const t = useT(installHintMsgs);
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem("install-hint-hidden") === "1"; } catch { return false; }
  });
  if (!isIOS() || isStandalone() || (dismissible && hidden)) return null;
  return (
    <div className="relative rounded-2xl border bg-card p-4 text-sm shadow-sm">
      {dismissible && (
        <button className="absolute right-1 top-1 flex size-11 items-center justify-center text-muted-foreground" aria-label={t.close}
          onClick={() => { setHidden(true); try { localStorage.setItem("install-hint-hidden", "1"); } catch {} }}>
          <X className="size-4" />
        </button>
      )}
      <p className="font-semibold">{t.title(APP_NAME)}</p>
      <p className="mt-1 text-muted-foreground">{t.desc}</p>
      <ol className="mt-3 space-y-1.5 text-muted-foreground">
        <li className="flex items-center gap-2">{t.step1a} <Share className="size-4 text-primary" /> {t.step1b}</li>
        <li className="flex items-center gap-2">{t.step2a} <SquarePlus className="size-4 text-primary" /> {t.step2b}</li>
      </ol>
    </div>
  );
}
