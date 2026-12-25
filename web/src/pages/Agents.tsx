import { useCallback, useEffect, useState } from "react";
import { Bot, Check, ChevronDown, Clock, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api";
import { PageHeader, useMe } from "@/App";
import { dateTime, relTime } from "@/lib/time";
import { useT } from "@/i18n";
import { agentsMsgs } from "@/i18n/agents";
import { AccountPicker, type AskMap, initialAsk, type PickableAccount, saveAsk } from "@/components/AccountPicker";

interface Conn {
  id: string;
  kind: "oauth" | "token";
  name: string;
  scope_all: number;
  always_ask: number;
  account_ids: string[];
  created_at: number;
  last_used_at: number | null;
  last_ip: string | null;
  expires_at: number | null;
  revoked_at: number | null;
}

interface Grant {
  id: string;
  expires_at: number;
  issuer: string;
  label: string;
  connection_name: string;
  requester: string;
}

const ORIGIN = location.origin;
const MCP_URL = `${ORIGIN}/mcp`;

export function AgentsPage() {
  const t = useT(agentsMsgs);
  const { refresh } = useMe();
  const [conns, setConns] = useState<Conn[] | null>(null);
  const [accounts, setAccounts] = useState<PickableAccount[]>([]);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ name: string; token: string; example?: string } | null>(null);
  const [editing, setEditing] = useState<Conn | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [grants, setGrants] = useState<Grant[]>([]);

  const load = useCallback(async () => {
    try {
      const [c, v, g] = await Promise.all([
        api<{ connections: Conn[] }>("GET", "/app-api/connections"),
        api<{ accounts: PickableAccount[] }>("GET", "/app-api/accounts"),
        api<{ grants: Grant[] }>("GET", "/app-api/grants").catch(() => ({ grants: [] })),
      ]);
      setConns(c.connections);
      setAccounts(v.accounts);
      setGrants(g.grants);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const revoke = async (c: Conn) => {
    if (!confirm(t.revokeConfirm(c.name))) return;
    try {
      await api("DELETE", `/app-api/connections/${c.id}`);
      toast.success(t.revoked);
      load();
      refresh(); // 復原後的提醒要跟著少一個
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const setAlwaysAsk = async (c: Conn, on: boolean) => {
    setConns((list) => list?.map((x) => (x.id === c.id ? { ...x, always_ask: on ? 1 : 0 } : x)) ?? null);
    try {
      await api("PATCH", `/app-api/connections/${c.id}`, { always_ask: on });
      toast.success(on ? t.alwaysAskOn : t.alwaysAskOff);
    } catch (e) {
      toast.error(errorMessage(e));
    }
    load();
  };

  const cancelGrant = async (g: Grant) => {
    try {
      await api("DELETE", `/app-api/grants/${g.id}`);
      toast.success(t.grantCanceled);
      load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const active = conns?.filter((c) => !c.revoked_at) ?? [];
  const terminal = /iPhone|iPad|Android/.test(navigator.userAgent) ? t.termNamePhone : /Windows/.test(navigator.userAgent) ? t.termNameWin : t.termNameMac;
  const nameOf = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a ? `${a.issuer}${a.require_approval ? t.askFirstTag : ""}` : t.deleted;
  };
  // 「試試看」用使用者自己有的帳號當例子，沒有就用 GitHub
  const example = accounts[0]?.issuer ?? "GitHub";

  return (
    <>
      <PageHeader title={t.title} subtitle={t.subtitle} />

      {!conns ? (
        <Skeleton className="h-24 rounded-2xl" />
      ) : active.length === 0 ? null : (
        <section>
        <h2 className="text-lg font-semibold">{t.connections}</h2>
        <p className="mb-3 mt-1 text-sm text-muted-foreground">{t.connectionsHint}</p>
        <ul className="space-y-3">
          {active.map((c) => (
            <li key={c.id} className="rounded-2xl border bg-card p-4 shadow-sm">
              <div className="flex items-start gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                  {c.kind === "oauth" ? <Bot className="size-5" /> : <KeyRound className="size-5" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-semibold">{c.name}</span>
                    <Badge variant="secondary" className="text-[10px]">{c.kind === "oauth" ? t.kindOauth : t.kindToken}</Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {c.last_used_at ? t.lastUsed(relTime(c.last_used_at)) : t.neverUsed}
                    {c.expires_at ? t.expiresAt(relTime(c.expires_at)) : ""}
                  </p>
                  <p className="mt-2 text-sm">
                    <span className="text-muted-foreground">{t.allowedAccounts}</span>
                    {[c.scope_all ? t.allMine : "", ...c.account_ids.map(nameOf)].filter(Boolean).join(t.sep) || t.none}
                  </p>
                </div>
              </div>
              <label className="mt-3 flex items-start justify-between gap-4 rounded-xl bg-muted/50 px-3 py-2.5">
                <span>
                  <span className="block text-sm font-medium">{t.alwaysAsk}</span>
                  <span className="block text-xs text-muted-foreground">{t.alwaysAskHint}</span>
                  {!!c.always_ask && <span className="mt-1 block text-xs text-muted-foreground">{t.alwaysAskOffNote}</span>}
                </span>
                <Switch checked={!!c.always_ask} aria-label={`${t.alwaysAsk}: ${c.name}`} onCheckedChange={(v) => setAlwaysAsk(c, v)} />
              </label>
              <div className="mt-3 flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setEditing(c)}>{t.adjust}</Button>
                <Button size="sm" variant="ghost" className="text-destructive" onClick={() => revoke(c)}><Trash2 /> {t.revoke}</Button>
              </div>
            </li>
          ))}
        </ul>
        </section>
      )}

      {conns && (active.length === 0 || showAdd) ? (
        <section className="rounded-2xl border bg-card p-4 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{t.addTitle}</h2>
            {active.length > 0 && <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)}>{t.closeAdd}</Button>}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{t.addHint}</p>
          <Tabs defaultValue="app" className="mt-3">
            <TabsList className="grid w-full grid-cols-2 gap-1 group-data-[orientation=horizontal]/tabs:h-auto sm:grid-cols-4">
              <TabsTrigger value="app">{t.tabApp}</TabsTrigger>
              <TabsTrigger value="cc">{t.tabClaudeCode}</TabsTrigger>
              <TabsTrigger value="codex">{t.tabCodex}</TabsTrigger>
              <TabsTrigger value="other">{t.tabOther}</TabsTrigger>
            </TabsList>
            <TabsContent value="app" className="pt-3 text-sm">
              <ol className="list-decimal space-y-2 pl-5">
                <li>{t.appStep1}</li>
                <li>{t.appStep2}<CopyBlock text={MCP_URL} /></li>
                <li>{t.allowStep}</li>
                <li>{t.tryStep(t.toolClaude, example)}</li>
              </ol>
              <p className="mt-2 text-xs text-muted-foreground">{t.appNote}</p>
            </TabsContent>
            <TabsContent value="cc" className="pt-3 text-sm">
              <ol className="list-decimal space-y-2 pl-5">
                <li>{t.pasteIn(terminal)}<CopyBlock text={`claude mcp add --scope user --transport http agentotp ${MCP_URL}`} /><p className="mt-1 text-xs text-muted-foreground">{t.ccScopeNote}</p></li>
                <li>{t.ccStep2}</li>
                <li>{t.allowStep}</li>
                <li>{t.tryStep(t.tabClaudeCode, example)}</li>
              </ol>
            </TabsContent>
            <TabsContent value="codex" className="pt-3 text-sm">
              <ol className="list-decimal space-y-2 pl-5">
                <li>{t.pasteIn(terminal)}<CopyBlock text={`codex mcp add agentotp --url ${MCP_URL}\ncodex mcp login agentotp`} /><p className="mt-1 text-xs text-muted-foreground">{t.codexNote}</p></li>
                <li>{t.allowStep}</li>
                <li>{t.tryStep(t.tabCodex, example)}</li>
              </ol>
            </TabsContent>
            <TabsContent value="other" className="pt-3 text-sm">
              <ol className="list-decimal space-y-2 pl-5">
                <li>{t.otherStep1}<div className="mt-2"><Button size="sm" className="rounded-full" onClick={() => setCreating(true)}><Plus /> {t.createToken}</Button></div></li>
                <li>{t.otherStep2}</li>
              </ol>
            </TabsContent>
          </Tabs>
          <p className="mt-3 text-xs text-muted-foreground">{t.doneNote}</p>
        </section>
      ) : conns ? (
        <Button variant="outline" className="mt-8 w-full rounded-2xl" onClick={() => setShowAdd(true)}><Plus /> {t.addNew}</Button>
      ) : null}

      {grants.length > 0 && (
        <section className="mt-8">
          <h2 className="flex items-center gap-2 text-lg font-semibold"><Clock className="size-5" /> {t.grantsTitle}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t.grantsDesc}</p>
          <ul className="mt-3 space-y-2">
            {grants.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{t.grantRow(g.connection_name, g.requester, g.issuer)}</p>
                  <p className="text-xs text-muted-foreground">{g.expires_at - Date.now() / 1000 > 365 * 86400 ? t.grantForever : t.grantUntil(dateTime(g.expires_at))}</p>
                </div>
                <Button size="sm" variant="ghost" className="text-destructive" onClick={() => cancelGrant(g)}>{t.grantCancel}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ScopeDialog
        open={creating || !!editing}
        conn={editing}
        accounts={accounts}
        onClose={() => { setCreating(false); setEditing(null); }}
        onDone={(r) => { setCreating(false); setEditing(null); if (r) setCreated(r); load(); }}
      />
      <TokenDialog created={created} example={example} onClose={() => setCreated(null)} />
    </>
  );
}

export function CopyBlock({ text, testId }: { text: string; testId?: string }) {
  const t = useT(agentsMsgs);
  const [ok, setOk] = useState(false);
  // 只在空白處換行：每個字（--url、http://…、Authorization:）包成不斷行的片段，整段指令都看得到，又不會從字中間切開。
  // 只有比一行還長的（例如 token 本身）才允許在任意處斷開。按鈕放在旁邊，不會蓋住指令
  const parts = text.split(/(\s+)/);
  return (
    <div className="mt-2 flex min-w-0 items-start gap-1 rounded-xl bg-muted">
      <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap p-3 font-mono text-xs text-foreground" data-testid={testId}>
        {parts.map((p, i) => (!p || /^\s+$/.test(p) ? p : <span key={i} className={p.length <= 40 ? "whitespace-nowrap" : "break-all"}>{p}</span>))}
      </pre>
      <button className="m-0.5 shrink-0 rounded-md p-3 hover:bg-background" aria-label={t.copy}
        onClick={async () => { await navigator.clipboard.writeText(text); setOk(true); setTimeout(() => setOk(false), 1500); }}>
        {ok ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

function ScopeDialog({ open, conn, accounts, onClose, onDone }: {
  open: boolean; conn: Conn | null; accounts: PickableAccount[]; onClose: () => void; onDone: (r?: { name: string; token: string; example?: string }) => void;
}) {
  const t = useT(agentsMsgs);
  const [name, setName] = useState("");
  const [all, setAll] = useState(false);
  const [ids, setIds] = useState<Set<string>>(new Set());
  const [expiry, setExpiry] = useState("0");
  const [ask, setAsk] = useState<AskMap>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(conn?.name ?? "");
    setAll(conn ? !!conn.scope_all : false);
    setIds(new Set(conn?.account_ids ?? []));
    setExpiry("0");
    setAsk(initialAsk(accounts));
    // 只在打開時初始化；背景重新載入帳號清單不能洗掉使用者正在改的選擇
  }, [open, conn]);

  const toggle = (id: string) => { const n = new Set(ids); n.has(id) ? n.delete(id) : n.add(id); setIds(n); };

  const submit = async () => {
    setBusy(true);
    try {
      // 「先問我」先存：AI 拿到存取權之前，要開的保護就已經生效
      await saveAsk(accounts, ask);
      if (conn) {
        await api("PATCH", `/app-api/connections/${conn.id}`, { all, account_ids: [...ids] });
        toast.success(t.updated);
        onDone();
      } else {
        const r = await api<{ token: string }>("POST", "/app-api/connections", { name, all, account_ids: [...ids], expires_days: Number(expiry) });
        // 「試試看」的例子要是這個 token 拿得到的帳號，挑名稱最短的比較好打
        const pool = accounts.filter((a) => (all ? a.mine : ids.has(a.id))).map((a) => a.issuer).sort((x, y) => x.length - y.length);
        onDone({ name, token: r.token, example: pool[0] });
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{conn ? t.editTitle(conn.name) : t.createToken}</DialogTitle>
          <DialogDescription>{t.scopeDesc}</DialogDescription>
        </DialogHeader>
        {!conn && (
          <div className="space-y-1.5">
            <Label>{t.nameLabel}</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t.namePlaceholder} maxLength={40} />
          </div>
        )}
        <AccountPicker accounts={accounts} all={all} setAll={setAll} ids={ids} toggle={toggle} ask={ask} setAsk={setAsk}
          label={t.accountsLabel} empty={t.noAccounts} />
        {!conn && (
          <div className="space-y-1.5">
            <Label htmlFor="token-expiry">{t.expiryLabel}</Label>
            <Select value={expiry} onValueChange={setExpiry}>
              <SelectTrigger id="token-expiry" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="0">{t.noExpiry}</SelectItem>
                <SelectItem value="7">{t.days7}</SelectItem>
                <SelectItem value="30">{t.days30}</SelectItem>
                <SelectItem value="90">{t.days90}</SelectItem>
                <SelectItem value="365">{t.year1}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="space-y-2">
          <Button className="w-full" onClick={submit} disabled={busy || (!conn && !name.trim()) || (!all && ids.size === 0)}>
            {busy && <Loader2 className="animate-spin" />}{conn ? t.save : t.createNeedsFaceId}
          </Button>
          {!all && ids.size === 0 && <p className="text-center text-xs text-warning">{t.pickAccountFirst}</p>}
          <p className="text-center text-xs text-muted-foreground">{conn ? t.sudoEdit : t.sudoCreate}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TokenDialog({ created, example: fallback, onClose }: { created: { name: string; token: string; example?: string } | null; example: string; onClose: () => void }) {
  const t = useT(agentsMsgs);
  if (!created) return null;
  const tok = created.token;
  const example = created.example ?? fallback;
  const win = /Windows/.test(navigator.userAgent);
  const terminal = win ? t.terminalWin : t.terminalMac;
  // Codex 讀環境變數裡的 token（官方建議，比寫死在設定檔安全）
  const codexEnv = win
    ? `setx AGENTOTP_TOKEN "${tok}"`
    : `echo 'export AGENTOTP_TOKEN="${tok}"' >> ~/.zshrc`;
  const uses: { title: string; how: string; text: string; after?: string }[] = [
    { title: t.useClaudeCode, how: terminal, text: `claude mcp add --scope user --transport http agentotp ${MCP_URL} --header "Authorization: Bearer ${tok}"`, after: t.useClaudeCodeAfter(example) },
    { title: t.useCodex, how: terminal, text: `${codexEnv}\ncodex mcp add agentotp --url ${MCP_URL} --bearer-token-env-var AGENTOTP_TOKEN`, after: t.useCodexAfter(example) },
    { title: t.otherMcp, how: t.otherMcpHow, text: JSON.stringify({ mcpServers: { agentotp: { type: "http", url: MCP_URL, headers: { Authorization: `Bearer ${tok}` } } } }, null, 2) },
    { title: t.scripts, how: t.scriptsHow, text: `${win ? "curl.exe" : "curl"} -H "Authorization: Bearer ${tok}" "${ORIGIN}/api/v1/code?query=${encodeURIComponent(example)}"` },
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t.tokenTitle(created.name)}</DialogTitle>
          <DialogDescription>{t.tokenDesc}</DialogDescription>
        </DialogHeader>
        <section className="min-w-0 space-y-2">
          <p className="text-sm font-semibold">{t.pickTool}</p>
          {uses.map((u) => (
            <details key={u.title} className="group rounded-xl border bg-card">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium">
                {u.title}
                <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <div className="px-3 pb-3 text-sm">
                <p className="text-muted-foreground">{u.how}</p>
                <CopyBlock text={u.text} />
                {u.after && <p className="mt-2 text-muted-foreground">{u.after}</p>}
              </div>
            </details>
          ))}
        </section>
        <details className="group min-w-0 text-sm">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-muted-foreground">
            <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" />{t.rawToken}
          </summary>
          <p className="mt-2 text-muted-foreground">{t.rawTokenHow}</p>
          <CopyBlock text={tok} testId="token-value" />
        </details>
        <Button onClick={onClose}>{t.savedIt}</Button>
      </DialogContent>
    </Dialog>
  );
}
