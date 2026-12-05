import { useEffect, useState } from "react";
import { AlertTriangle, Bot, Fingerprint, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage } from "@/lib/api";
import { isKnownClientHost } from "@shared/clients";
import { useT } from "@/i18n";
import { useRouter } from "@/lib/router";
import { connectMsgs } from "@/i18n/connect";
import type { VaultAccount } from "./Vault";

interface Consent {
  clientName: string;
  clientUri?: string;
  /** 用網址當 client_id 的新式用戶端（CIMD）：這個網域是驗證過的 */
  clientDomain?: string;
  redirectHost: string;
  redirectIsLoopback: boolean;
}


/** OAuth 同意頁：Claude 等連接器要求存取時，選擇可以用哪些帳號 */
export function ConnectPage({ rid }: { rid: string }) {
  const t = useT(connectMsgs);
  const { navigate } = useRouter();
  const [consent, setConsent] = useState<Consent | null>(null);
  const [accounts, setAccounts] = useState<VaultAccount[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [all, setAll] = useState(false);
  const [ids, setIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      api<{ consent: Consent }>("GET", `/app-api/oauth/${rid}`),
      api<{ accounts: VaultAccount[] }>("GET", "/app-api/accounts"),
    ]).then(([c, v]) => {
      setConsent(c.consent);
      setName(c.consent.clientName || t.defaultName);
      setAccounts(v.accounts);
    }).catch((e) => setErr(errorMessage(e)));
  }, [rid]);

  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny");
    try {
      const r = await api<{ redirectTo: string }>("POST", `/app-api/oauth/${rid}`, { approve, name, all, account_ids: [...ids] });
      location.href = r.redirectTo;
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(null);
    }
  };

  const toggle = (id: string) => { const n = new Set(ids); n.has(id) ? n.delete(id) : n.add(id); setIds(n); };
  const known = consent && (isKnownClientHost(consent.redirectHost) || consent.redirectIsLoopback);

  if (err) return (
    <div className="mx-auto max-w-sm py-20 text-center">
      <p className="text-muted-foreground">{err}</p>
      <Button variant="outline" className="mt-6" onClick={() => navigate("/")}>{t.toVault}</Button>
    </div>
  );
  if (!consent) return <Loader2 className="mx-auto mt-24 size-6 animate-spin text-muted-foreground" />;

  return (
    <div className="mx-auto max-w-md pt-6">
      <div className="mx-auto flex size-16 items-center justify-center rounded-2xl bg-accent text-accent-foreground"><Bot className="size-8" /></div>
      <h1 className="mt-5 text-center text-2xl font-bold">{t.heading(consent.clientName)}</h1>
      {consent.clientDomain && <p className="mt-2 text-center text-sm font-medium text-success">{t.verifiedDomain(consent.clientDomain)}</p>}
      <p className="mt-2 text-center text-sm text-muted-foreground">
        {consent.redirectIsLoopback ? t.redirectLocal : <>{t.redirectNote}<b className="text-foreground">{consent.redirectHost}</b></>}
      </p>
      {!known && (
        <div className="mt-4 flex gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>{t.unknownHost}</span>
        </div>
      )}
      <div className="mt-6 space-y-1.5">
        <Label htmlFor="conn-name">{t.nameLabel}</Label>
        <Input id="conn-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
      </div>
      <div className="mt-4 space-y-2">
        <Label>{t.accountsLabel}</Label>
        <label className="flex items-center gap-3 rounded-xl border p-3">
          <Checkbox checked={all} onCheckedChange={(v) => setAll(!!v)} />
          <span className="text-sm">{t.allMineFuture}</span>
        </label>
        {(
          <div className="max-h-64 space-y-1 overflow-y-auto rounded-xl border p-2">
            {accounts.length === 0 && <p className="p-2 text-sm text-muted-foreground">{t.noAccounts}</p>}
            {accounts.filter((a) => !(all && a.mine)).map((a) => (
              <label key={a.id} className="flex items-center gap-3 rounded-lg p-2 hover:bg-accent/50">
                <Checkbox checked={ids.has(a.id)} onCheckedChange={() => toggle(a.id)} />
                <span className="text-sm"><span className="font-medium">{a.issuer}</span> <span className="text-muted-foreground">{a.label}</span>{!a.mine && <span className="text-muted-foreground">{t.sharedBy(a.owner_name)}</span>}</span>
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3">
        <Button variant="outline" size="lg" className="h-12 rounded-xl" disabled={!!busy} onClick={() => decide(false)}>
          {busy === "deny" && <Loader2 className="animate-spin" />} {t.deny}
        </Button>
        <Button size="lg" className="h-12 rounded-xl" disabled={!!busy || (!all && ids.size === 0) || !name.trim()} onClick={() => decide(true)}>
          {busy === "approve" ? <Loader2 className="animate-spin" /> : <Fingerprint />} {t.allow}
        </Button>
      </div>
      {!all && ids.size === 0 && <p className="mt-3 text-center text-sm text-warning">{t.pickFirst}</p>}
      <p className="mt-4 text-center text-xs text-muted-foreground">{t.footer}</p>
    </div>
  );
}
