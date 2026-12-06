import { useEffect, useState } from "react";
import { ExternalLink, KeyRound, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { VaultShell } from "./Login";
import { APP_NAME } from "@shared/brand";
import { decodeSecret, secretCandidates, setupProof } from "@shared/keys";
import { useT } from "@/i18n";
import { rootKeyMsgs } from "@/i18n/rootKey";

export const SECRET_GENERATOR_URL = "https://kuanlinb.github.io/agentotp/secret/";

export interface SetupStatus {
  needs_setup: boolean;
  root_secret: boolean;
  /** 舊版伺服器沒有這個欄位 */
  root_secret_state?: "ok" | "missing" | "invalid";
  root_secret_error?: string;
  recover_enabled: boolean;
}

/** 怎麼在 Cloudflare 換根金鑰（設定頁和「根金鑰不能用」頁共用） */
function ReplaceSteps({ withMake = true }: { withMake?: boolean }) {
  const t = useT(rootKeyMsgs);
  return (
    <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">
      {withMake && (
        <li>
          {t.stepMake}{" "}
          <a href={SECRET_GENERATOR_URL} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-4">
            {t.stepMakeLink}<ExternalLink className="size-3.5" />
          </a>
        </li>
      )}
      <li>{t.stepDashboard}</li>
      <li>{t.stepEdit}</li>
    </ol>
  );
}

/** 首次設定和緊急復原共用：貼上根金鑰，瀏覽器算出證明，伺服器回一個一小時有效的管理員連結 */
export function RootKeyPage({ mode }: { mode: "setup" | "recover" }) {
  const { navigate } = useRouter();
  const t = useT(rootKeyMsgs);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  // 還沒有管理員時「回到登入」只會回到這一頁，所以不顯示
  const [hasAdmin, setHasAdmin] = useState(mode === "recover");
  useEffect(() => {
    api<SetupStatus>("GET", "/auth/setup/status").then((s) => setHasAdmin(!s.needs_setup)).catch(() => {});
  }, []);

  const submit = async () => {
    setErr(null);
    setWrong(false);
    const candidates = secretCandidates(secret).filter((s) => {
      try { decodeSecret(s); return true; } catch { return false; }
    });
    if (!candidates.length) {
      try {
        decodeSecret(secretCandidates(secret)[0]);
      } catch (e) {
        const code = (e as { code?: string }).code;
        setErr(code === "root_secret_short" ? t.root_secret_short : t.root_secret_format);
      }
      return;
    }
    setBusy(true);
    try {
      for (let i = 0; ; i++) {
        try {
          const { nonce } = await api<{ nonce: string }>("POST", "/auth/setup/challenge", { purpose: mode });
          const proof = await setupProof(candidates[i], nonce);
          const { url } = await api<{ url: string }>("POST", mode === "setup" ? "/auth/setup/claim" : "/auth/setup/recover", { nonce, proof });
          setSecret("");
          location.assign(url);
          return;
        } catch (e) {
          // 貼的是被引號包住的值：去掉引號不對，再試原樣一次
          if (e instanceof ApiError && e.code === "bad_proof" && i + 1 < candidates.length) continue;
          throw e;
        }
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "bad_proof") setWrong(true);
      else setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <VaultShell>
      <div className="flex flex-col items-center pt-6 text-center">
        <div className="flex size-16 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <KeyRound className="size-8" />
        </div>
      </div>
      <div className="mt-8 flex flex-1 flex-col">
        <h1 className="text-[28px] font-bold leading-tight tracking-tight">
          {mode === "setup" ? t.setupTitle(APP_NAME) : t.recoverTitle}
        </h1>
        <p className="mt-3 text-[15px] text-muted-foreground">{mode === "setup" ? t.setupDesc : t.recoverDesc}</p>
        <p className="mt-2 text-[13px] text-muted-foreground">{t.localOnly}</p>
        <Label htmlFor="root-secret" className="mt-6">{t.label}</Label>
        <Textarea
          id="root-secret" value={secret} onChange={(e) => setSecret(e.target.value)} rows={3}
          autoComplete="off" autoCapitalize="off" spellCheck={false} className="mt-2 font-mono text-sm"
          aria-describedby="root-secret-hint"
        />
        <p id="root-secret-hint" className="mt-1.5 text-xs text-muted-foreground">{t.pasteHint}</p>
        {err && <p role="alert" className="mt-3 text-sm text-destructive">{err}</p>}
        {wrong && (
          <div role="alert" className="mt-4 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">
            <p className="flex items-center gap-2 font-semibold"><TriangleAlert className="size-4 shrink-0 text-warning" />{t.wrongTitle}</p>
            <p className="mt-1.5">{t.wrongWhere}</p>
            {mode === "setup" && !hasAdmin ? (
              <>
                <p className="mt-2">{t.wrongReplace}</p>
                <ReplaceSteps />
                <p className="mt-2 text-muted-foreground">{t.wrongThen}</p>
              </>
            ) : (
              <p className="mt-2 text-muted-foreground">{t.wrongRecover}</p>
            )}
          </div>
        )}
        <Button className="mt-6 h-12" disabled={busy || !secret.trim()} onClick={submit}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {mode === "setup" ? t.setupBtn : t.recoverBtn}
        </Button>
        {hasAdmin && <Button variant="ghost" className="mt-2" onClick={() => navigate("/", true)}>{t.back}</Button>}
      </div>
    </VaultShell>
  );
}

/** 根金鑰沒設定或不能用：網站整個不能動，告訴部署的人怎麼在 Cloudflare 修好（絕不顯示金鑰本身） */
export function RootSecretProblemPage({ status, onRecheck }: { status: SetupStatus; onRecheck: () => Promise<SetupStatus | null> }) {
  const t = useT(rootKeyMsgs);
  const [busy, setBusy] = useState(false);
  const [still, setStill] = useState(false);
  const missing = status.root_secret_state === "missing";
  const recheck = async () => {
    setBusy(true);
    setStill(false);
    const s = await onRecheck().catch(() => null);
    setBusy(false);
    if (!s || s.root_secret_state === status.root_secret_state) setStill(true);
  };
  return (
    <VaultShell>
      <div className="flex flex-col items-center pt-6 text-center">
        <div className="flex size-16 items-center justify-center rounded-2xl bg-warning/10 text-warning">
          <KeyRound className="size-8" />
        </div>
      </div>
      <div className="mt-8 flex flex-1 flex-col">
        <h1 className="text-[28px] font-bold leading-tight tracking-tight">{missing ? t.missingTitle : t.invalidTitle}</h1>
        <p className="mt-3 text-[15px] text-muted-foreground">
          {missing ? t.missingDesc : t.invalidDesc(status.root_secret_error === "root_secret_short" ? t.invalidShort : t.invalidOther)}
        </p>
        <div className="mt-5 rounded-2xl border bg-card p-4 shadow-sm">
          <ReplaceSteps withMake={status.needs_setup} />
          <p className="mt-3 text-sm text-muted-foreground">{t.stepReload}</p>
        </div>
        <p className={status.needs_setup ? "mt-4 text-sm text-muted-foreground" : "mt-4 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm"}>
          {status.needs_setup ? t.lossless : t.keepOriginal}
        </p>
        <Button className="mt-6 h-12" disabled={busy} onClick={recheck}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          {t.checkAgain}
        </Button>
        {still && <p role="status" className="mt-3 text-center text-sm text-muted-foreground">{t.stillBroken}</p>}
      </div>
    </VaultShell>
  );
}
