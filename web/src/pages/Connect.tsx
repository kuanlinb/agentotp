import { useEffect, useState } from "react";
import { AlertTriangle, Bot, Fingerprint, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage } from "@/lib/api";
import { isKnownClientHost } from "@shared/clients";
import { APP_NAME } from "@shared/brand";
import { useMe } from "@/App";
import { AccountPicker, type AskMap, initialAsk, type PickableAccount, saveAsk } from "@/components/AccountPicker";
import { Brand } from "./Login";
import { useT } from "@/i18n";
import { useRouter } from "@/lib/router";
import { connectMsgs } from "@/i18n/connect";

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
  const { me } = useMe();
  const [consent, setConsent] = useState<Consent | null>(null);
  const [accounts, setAccounts] = useState<PickableAccount[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [all, setAll] = useState(false);
  const [ids, setIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<AskMap>({});
  // 「先勾帳號」的提醒只在按過允許之後才出現，一打開頁面就警告會讓人以為出錯了
  const [tried, setTried] = useState(false);

  useEffect(() => {
    Promise.all([
      api<{ consent: Consent }>("GET", `/app-api/oauth/${rid}`),
      api<{ accounts: PickableAccount[] }>("GET", "/app-api/accounts"),
    ]).then(([c, v]) => {
      setConsent(c.consent);
      setName(c.consent.clientName || t.defaultName);
      setAccounts(v.accounts);
      setAsk(initialAsk(v.accounts));
    }).catch((e) => setErr(errorMessage(e)));
  }, [rid]);

  const nothingPicked = !all && ids.size === 0;
  const decide = async (approve: boolean) => {
    if (approve && nothingPicked) { setTried(true); return; }
    setBusy(approve ? "approve" : "deny");
    try {
      // 「先問我」先存，AI 拿到存取權時保護已經生效
      if (approve) await saveAsk(accounts, ask);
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
    <div className="mx-auto max-w-md pt-2">
      {/* 品牌和登入身分：讓人確定這是自己的 AgentOTP，再決定要不要給權限 */}
      <header className="flex items-center justify-between gap-3 border-b pb-3">
        <span className="flex shrink-0 items-center gap-2"><Brand size={28} /><span className="font-display text-lg font-bold">{APP_NAME}</span></span>
        {me && <span className="min-w-0 truncate text-right text-xs text-muted-foreground" data-testid="signed-in-as">{t.signedInAs(me.display_name)}</span>}
      </header>
      <div className="mx-auto mt-6 flex size-16 items-center justify-center rounded-2xl bg-accent text-accent-foreground"><Bot className="size-8" /></div>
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
      <div className="mt-4">
        <AccountPicker accounts={accounts} all={all} setAll={setAll} ids={ids} toggle={toggle} ask={ask} setAsk={setAsk}
          label={t.accountsLabel} empty={t.noAccounts} listClassName="max-h-72" />
      </div>
      {/* 提示放在按鈕上方：手機上放下面會落在畫面外，看起來像按了沒反應 */}
      <p role="alert" className="mt-4 min-h-5 text-center text-sm text-destructive">{tried && nothingPicked ? t.pickFirst : ""}</p>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <Button variant="outline" size="lg" className="h-12 rounded-xl" disabled={!!busy} onClick={() => decide(false)}>
          {busy === "deny" && <Loader2 className="animate-spin" />} {t.deny}
        </Button>
        <Button size="lg" className="h-12 rounded-xl" disabled={!!busy || !name.trim()} onClick={() => decide(true)}>
          {busy === "approve" ? <Loader2 className="animate-spin" /> : <Fingerprint />} {t.allow}
        </Button>
      </div>
      <p className="mt-3 text-center text-xs text-muted-foreground">{t.sudoNote}{t.sep}{t.footer}</p>
    </div>
  );
}
