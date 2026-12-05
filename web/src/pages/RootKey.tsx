import { useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { VaultShell } from "./Login";
import { APP_NAME } from "@shared/brand";
import { decodeSecret, setupProof } from "@shared/keys";
import { useT } from "@/i18n";
import { rootKeyMsgs } from "@/i18n/rootKey";

/** 首次設定和緊急復原共用：貼上根金鑰，瀏覽器算出證明，伺服器回一個一小時有效的管理員連結 */
export function RootKeyPage({ mode }: { mode: "setup" | "recover" }) {
  const { navigate } = useRouter();
  const t = useT(rootKeyMsgs);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setErr(null);
    try {
      decodeSecret(secret);
    } catch (e) {
      const code = (e as { code?: string }).code;
      setErr(code === "root_secret_format" ? t.root_secret_format : code === "root_secret_short" ? t.root_secret_short : (e as Error).message);
      return;
    }
    setBusy(true);
    try {
      const { nonce } = await api<{ nonce: string }>("POST", "/auth/setup/challenge", { purpose: mode });
      const proof = await setupProof(secret, nonce);
      const { url } = await api<{ url: string }>("POST", mode === "setup" ? "/auth/setup/claim" : "/auth/setup/recover", { nonce, proof });
      setSecret("");
      location.assign(url);
    } catch (e) {
      setErr(errorMessage(e));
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
        <p className="mt-3 text-[15px] text-muted-foreground">
          {mode === "setup"
            ? t.setupDesc
            : t.recoverDesc}
        </p>
        <p className="mt-2 text-[13px] text-muted-foreground">{t.localOnly}</p>
        <Label htmlFor="root-secret" className="mt-6">{t.label}</Label>
        <Textarea
          id="root-secret" value={secret} onChange={(e) => setSecret(e.target.value)} rows={3}
          autoComplete="off" autoCapitalize="off" spellCheck={false} className="mt-2 font-mono text-sm"
        />
        {err && <p role="alert" className="mt-3 text-sm text-destructive">{err}</p>}
        <Button className="mt-6 h-12" disabled={busy || !secret.trim()} onClick={submit}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {mode === "setup" ? t.setupBtn : t.recoverBtn}
        </Button>
        <Button variant="ghost" className="mt-2" onClick={() => navigate("/", true)}>{t.back}</Button>
      </div>
    </VaultShell>
  );
}
