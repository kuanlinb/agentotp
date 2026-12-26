import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BellOff, Bot, CircleCheck, Copy, KeyRound, Loader2, Lock, MoreHorizontal, Plus, Search, Smartphone, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api, apiNoReauth, errorMessage, isPhoneUa } from "@/lib/api";
import { enablePush, isIOS, isStandalone, pushSupported } from "@/lib/push";
import { PhoneSetupDialog } from "@/components/PhoneSetup";
import { useRouter } from "@/lib/router";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { vaultMsgs } from "@/i18n/vault";
import { PageHeader, useMe } from "@/App";
import { InstallHint } from "@/components/InstallHint";
import { AddAccountSheet } from "@/components/AddAccountSheet";
import { AccountSheet } from "@/components/AccountSheet";

export interface VaultAccount {
  id: string;
  issuer: string;
  label: string;
  digits: number;
  period: number;
  algorithm: string;
  require_approval: boolean;
  notify_access?: boolean;
  owner_id: string;
  owner_name: string;
  mine: boolean;
  shared_with: { id: string; name: string; pending?: boolean }[];
  code: string;
  next_code: string;
  expires_in: number;
  /** 伺服器算不出這個帳號的碼（例如金鑰不見） */
  error?: string;
}

interface ShareInvitation { account_id: string; issuer: string; label: string; owner_name: string; created_at: number }

export function VaultPage() {
  const t = useT(vaultMsgs);
  const { navigate } = useRouter();
  const [accounts, setAccounts] = useState<VaultAccount[] | null>(null);
  const [invitations, setInvitations] = useState<ShareInvitation[]>([]);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = accounts?.find((a) => a.id === selectedId) ?? null;
  const [tick, setTick] = useState(Date.now());
  const fetchedAt = useRef(0);
  const offset = useRef(0);

  const loading = useRef(false);

  const load = useCallback(async () => {
    loading.current = true;
    try {
      const v = await api<{ server_time: number; accounts: VaultAccount[]; share_invitations?: ShareInvitation[] }>("GET", "/app-api/vault");
      setInvitations(v.share_invitations ?? []);
      offset.current = v.server_time - Date.now();
      fetchedAt.current = v.server_time;
      // Service2 排在 Service10 前面
      const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      setAccounts(v.accounts.sort((x, y) => byName.compare(x.issuer, y.issuer) || byName.compare(x.label, y.label)));
    } catch (e) {
      toast.error(errorMessage(e), { id: "vault-load" });
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // 「開始使用」清單和通知提醒要用的：AI 連線、收得到通知的裝置
  const [setup, setSetup] = useState<{ connections: SetupConn[]; devices: { ua: string | null }[] } | null>(null);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const loadSetup = useCallback(async () => {
    try {
      const [c, d] = await Promise.all([
        apiNoReauth<{ connections: SetupConn[] }>("GET", "/app-api/connections"),
        apiNoReauth<{ devices: { ua: string | null }[] }>("GET", "/app-api/push/devices"),
      ]);
      setSetup({ connections: c.connections, devices: d.devices });
    } catch {
      // 拿不到就不顯示清單和提醒
    }
  }, []);
  useEffect(() => {
    loadSetup();
    const onVis = () => { if (!document.hidden) loadSetup(); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [loadSetup]);

  // 每秒更新倒數；任何帳號跨過週期就重新抓
  useEffect(() => {
    const t = setInterval(() => {
      const n = Date.now();
      setTick(n);
      if (!accounts?.length || document.hidden) return;
      const serverNow = n + offset.current;
      const crossed = accounts.some((a) => Math.floor(serverNow / 1000 / a.period) > Math.floor(fetchedAt.current / 1000 / a.period));
      if (crossed && !loading.current) load();
    }, 1000);
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [accounts, load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!accounts) return null;
    return q ? accounts.filter((a) => `${a.issuer} ${a.label} ${a.owner_name}`.toLowerCase().includes(q)) : accounts;
  }, [accounts, query]);

  return (
    <>
      <PageHeader
        title={t.title}
        subtitle={accounts?.length ? t.subtitle(accounts.length, touchScreen()) : undefined}
        action={<Button size="icon" className="size-11 rounded-full" onClick={() => setAdding(true)} aria-label={t.addAccount}><Plus className="size-5" /></Button>}
      />
      <div className="mb-4 space-y-3">
        {accounts && setup && (
          <>
            <PushNotice accounts={accounts} connections={setup.connections} devices={setup.devices} onPhone={() => setPhoneOpen(true)} onChanged={loadSetup} />
            <GetStarted accounts={accounts} connections={setup.connections} devices={setup.devices}
              onAdd={() => setAdding(true)} onPhone={() => setPhoneOpen(true)} />
          </>
        )}
        <InstallHint dismissible />
        {invitations.map((inv) => <ShareInvitationCard key={inv.account_id} inv={inv} onDone={load} />)}
      </div>
      {accounts && accounts.length > 3 && (
        <div className="relative mb-4">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.searchPlaceholder} className="h-11 rounded-xl pl-10 text-base" />
        </div>
      )}
      {!filtered ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[92px] rounded-2xl" />)}</div>
      ) : accounts!.length === 0 ? (
        <EmptyState onAdd={() => setAdding(true)} />
      ) : filtered.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-muted-foreground">{t.notFound(query)}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t.searchHint}</p>
          <Button variant="outline" size="sm" className="mt-4" onClick={() => setQuery("")}>{t.clearSearch}</Button>
        </div>
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-2">
          {filtered.map((a) => (
            <CodeCard key={a.id} a={a} now={tick + offset.current} fetchedAt={fetchedAt.current} onMore={() => setSelectedId(a.id)} />
          ))}
        </ul>
      )}
      <AddAccountSheet open={adding} onOpenChange={setAdding} onAdded={load} />
      <AccountSheet account={selected} onClose={() => { setSelectedId(null); loadSetup(); }} onChanged={load} />
      <PhoneSetupDialog open={phoneOpen} onOpenChange={setPhoneOpen} onAdded={loadSetup} />
    </>
  );
}

interface SetupConn { id: string; revoked_at: number | null; expires_at: number | null; always_ask?: number | boolean }

const touchScreen = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
const activeConn = (c: SetupConn) => !c.revoked_at && (!c.expires_at || c.expires_at * 1000 > Date.now());

/** 新使用者的三個步驟：加帳號、連 AI、設定手機。做完會自己打勾，全部完成或按關閉就不再顯示 */
function GetStarted({ accounts, connections, devices, onAdd, onPhone }: {
  accounts: VaultAccount[]; connections: SetupConn[]; devices: { ua: string | null }[]; onAdd: () => void; onPhone: () => void;
}) {
  const t = useT(vaultMsgs);
  const { me } = useMe();
  const { navigate } = useRouter();
  const key = `abx_get_started_hidden:${me?.id ?? ""}`;
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(key) === "1"; } catch { return false; } });
  const onPhoneNow = isPhoneUa();
  const steps = [
    { done: accounts.length > 0, icon: KeyRound, title: t.step1, desc: t.step1Desc, btn: t.step1Btn, act: onAdd },
    { done: connections.some(activeConn), icon: Bot, title: t.step2, desc: t.step2Desc, btn: t.step2Btn, act: () => navigate("/agents") },
    {
      // 要有一台手機或平板開了通知，AI 要碼時才找得到你
      done: devices.some((d) => isPhoneUa(d.ua || "")), icon: Smartphone, title: t.step3,
      desc: onPhoneNow ? t.step3DescPhone : t.step3DescDesktop, btn: onPhoneNow ? t.step3BtnPhone : t.step3BtnDesktop,
      act: onPhoneNow ? () => navigate("/settings") : onPhone,
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (hidden || doneCount === steps.length) return null;
  return (
    <section className="relative rounded-2xl border bg-card p-4 shadow-sm" aria-labelledby="get-started-title">
      <button className="absolute right-1 top-1 flex size-11 items-center justify-center rounded-full text-muted-foreground hover:text-foreground" aria-label={t.startHide}
        onClick={() => { setHidden(true); try { localStorage.setItem(key, "1"); } catch { /* private mode */ } }}>
        <X className="size-4" />
      </button>
      <div className="flex items-baseline gap-2 pr-10">
        <h2 id="get-started-title" className="font-semibold">{t.startTitle}</h2>
        <span className="text-xs text-muted-foreground">{t.startProgress(doneCount, steps.length)}</span>
      </div>
      <p className="mt-0.5 pr-10 text-sm text-muted-foreground">{t.startDesc}</p>
      <ol className="mt-3 divide-y">
        {steps.map((s, i) => (
          <li key={i} className="flex items-center gap-3 py-2.5 first:pt-1 last:pb-0">
            {s.done
              ? <CircleCheck className="size-6 shrink-0 text-success" aria-label={t.stepDone} />
              : <span className="flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-brass/60 text-xs font-semibold text-foreground">{i + 1}</span>}
            <div className="min-w-0 flex-1">
              <p className={cn("text-sm font-medium", s.done && "text-muted-foreground line-through decoration-muted-foreground/50")}>{s.title}</p>
              {!s.done && <p className="text-xs text-muted-foreground">{s.desc}</p>}
            </div>
            {!s.done && <Button size="sm" variant={steps.findIndex((x) => !x.done) === i ? "default" : "outline"} className="shrink-0" onClick={s.act}>{s.btn}</Button>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** 開了「先問我」卻沒有任何裝置收得到通知：一直顯示，直到開了通知為止 */
function PushNotice({ accounts, connections, devices, onPhone, onChanged }: {
  accounts: VaultAccount[]; connections: SetupConn[]; devices: { ua: string | null }[]; onPhone: () => void; onChanged: () => void;
}) {
  const t = useT(vaultMsgs);
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const asking = accounts.filter((a) => a.mine && a.require_approval).length;
  const alwaysAsk = connections.some((c) => activeConn(c) && !!c.always_ask);
  if (devices.length > 0 || (!asking && !alwaysAsk)) return null;
  // iPhone 要先加到主畫面才能開通知；手機以外的裝置建議加手機（審核多半在手機上做）
  const canHere = pushSupported() && !(isIOS() && !isStandalone());
  const turnOn = async () => {
    setBusy(true);
    try {
      await enablePush();
      toast.success(t.pushOn);
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section role="status" className="flex gap-3 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">
      <BellOff className="mt-0.5 size-5 shrink-0 text-warning" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{t.pushTitle}</p>
        <p className="mt-1">{asking ? t.pushDesc(asking) : t.pushDescConn}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {!isPhoneUa() && <Button size="sm" onClick={onPhone}><Smartphone /> {t.pushPhone}</Button>}
          {canHere ? (
            <Button size="sm" variant={isPhoneUa() ? "default" : "outline"} disabled={busy} onClick={turnOn}>
              {busy && <Loader2 className="animate-spin" />} {t.pushHere}
            </Button>
          ) : isPhoneUa() && (
            <Button size="sm" onClick={() => navigate("/settings")}>{t.pushSettings}</Button>
          )}
        </div>
      </div>
    </section>
  );
}

/** 別人想分享帳號給我：接受後才會出現在保險箱 */
function ShareInvitationCard({ inv, onDone }: { inv: ShareInvitation; onDone: () => void }) {
  const t = useT(vaultMsgs);
  const { me } = useMe();
  const [busy, setBusy] = useState(false);
  const act = async (accept: boolean) => {
    setBusy(true);
    try {
      if (accept) await api("POST", `/app-api/accounts/${inv.account_id}/shares/accept`);
      else await api("DELETE", `/app-api/accounts/${inv.account_id}/shares/${me!.id}`);
      toast.success(accept ? t.inviteAccepted(inv.issuer) : t.inviteDeclined);
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const name = `${inv.issuer}${inv.label ? ` (${inv.label})` : ""}`;
  return (
    <div className="rounded-2xl border bg-card px-4 py-3" role="region" aria-label={t.inviteAria(inv.owner_name, name)}>
      <p className="text-sm"><span className="font-semibold">{inv.owner_name}</span>{t.inviteText(name)}</p>
      <p className="mt-1 text-xs text-muted-foreground">{t.inviteHint}</p>
      <div className="mt-3 flex gap-2">
        <Button size="sm" disabled={busy} onClick={() => act(true)}>{t.inviteAccept}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => act(false)}>{t.inviteDecline}</Button>
      </div>
    </div>
  );
}

function EmptyState({ onAdd }: { onAdd: () => void }) {
  const t = useT(vaultMsgs);
  return (
    <div className="flex flex-col items-center rounded-3xl border border-dashed px-6 py-14 text-center">
      <div className="flex size-14 items-center justify-center rounded-2xl bg-accent text-accent-foreground"><Lock className="size-6" /></div>
      <p className="mt-4 text-lg font-semibold">{t.emptyTitle}</p>
      <p className="mt-1 max-w-xs text-sm text-muted-foreground">{t.emptyDesc}</p>
      <p className="mt-2 max-w-xs text-sm text-muted-foreground">{t.sharedAppearHere}</p>
      <Button className="mt-6 rounded-xl" onClick={onAdd}><Plus /> {t.addFirst}</Button>
    </div>
  );
}

function formatCode(code: string) {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

function CodeCard({ a, now, fetchedAt, onMore }: { a: VaultAccount; now: number; fetchedAt: number; onMore: () => void }) {
  const t = useT(vaultMsgs);
  const remaining = a.period - (Math.floor(now / 1000) % a.period);
  // 抓資料之後跨過週期：先顯示 next_code，等重新抓到新資料
  const passed = Math.floor(now / 1000 / a.period) - Math.floor(fetchedAt / 1000 / a.period);
  const code = passed <= 0 ? a.code : passed === 1 ? a.next_code : "·".repeat(a.digits);
  const urgent = remaining <= 5;

  const copy = async () => {
    if (a.error) { toast.error(t.unreadable); return; }
    const value = urgent && passed <= 0 ? a.next_code : code;
    try {
      await navigator.clipboard.writeText(value);
      api("POST", `/app-api/accounts/${a.id}/copied`).catch(() => {});
      toast.success(urgent && passed <= 0 ? t.copiedNext : t.copied, { duration: 1500 });
    } catch {
      toast.error(t.copyFailed);
    }
  };

  return (
    <li className="min-w-0 rounded-2xl border bg-card shadow-[0_1px_0_rgba(14,26,43,0.04),0_8px_24px_-16px_rgba(14,26,43,0.25)] transition-[transform,background-color] active:scale-[0.99] active:bg-accent/60">
      <div className="flex items-center gap-3 px-4 pt-4">
        <Avatar name={a.issuer} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-semibold">{a.issuer}</span>
            {a.require_approval && (
              <span className="flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-warning" title={t.aiNeedsApprovalHint}>
                <Lock className="size-3.5" aria-hidden />{t.aiNeedsApproval}
              </span>
            )}
            {!a.mine && <Badge variant="secondary" className="h-5 shrink-0 gap-1 px-1.5 text-[10px]"><Users className="size-3" />{a.owner_name}</Badge>}
          </div>
          {a.error ? <div className="truncate text-xs text-destructive">{t.unreadable}</div>
            : a.label && <div className="truncate text-xs text-muted-foreground">{a.label}</div>}
        </div>
        <Ring remaining={remaining} period={a.period} urgent={urgent} />
        <Button variant="ghost" size="icon" className="-mr-2 size-9 shrink-0 rounded-full text-muted-foreground" onClick={onMore} aria-label={t.more}>
          <MoreHorizontal />
        </Button>
      </div>
      <button className="flex w-full items-end justify-between gap-2 px-4 pb-4 pt-1 text-left" disabled={passed > 1} onClick={copy} aria-label={`${t.copyCodeFor(a.issuer)} ${code}`}>
        <CodeTiles code={code} urgent={urgent} />
        {urgent && passed <= 0 ? (
          <span className="pb-1 text-right text-[11px] leading-tight text-muted-foreground">{t.next}<br /><span className="font-mono tabular-nums text-foreground">{formatCode(a.next_code)}</span></span>
        ) : (
          <Copy className="mb-2 size-4 shrink-0 text-muted-foreground/60" />
        )}
      </button>
    </li>
  );
}

/** 密碼鎖轉輪：每一位數字一格，換碼時逐位往上滾 */
function CodeTiles({ code, urgent }: { code: string; urgent: boolean }) {
  const half = code.length === 8 ? 4 : 3;
  return (
    <div className="mt-2 flex items-center font-mono" aria-label={code}>
      {code.split("").map((d, i) => (
        <span key={i} className={cn("flex", i === half && "ml-2")}>
          <span
            key={`${code}-${i}`}
            className={cn(
              "tumble mr-1 flex h-11 items-center justify-center rounded-lg border border-tile-edge bg-tile font-semibold tabular-nums shadow-[inset_0_-2px_0_rgba(0,0,0,0.06)]",
              code.length > 6 ? "w-[28px] text-[19px]" : "w-[32px] text-[22px]",
              urgent ? "text-destructive" : "text-foreground",
            )}
            style={{ animationDelay: `${i * 35}ms` }}
          >
            {d}
          </span>
        </span>
      ))}
    </div>
  );
}

function Ring({ remaining, period, urgent }: { remaining: number; period: number; urgent: boolean }) {
  const r = 15, c = 2 * Math.PI * r;
  return (
    <div className="relative size-10 shrink-0">
      <svg viewBox="0 0 36 36" className="size-10 -rotate-90">
        <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3" className="stroke-muted" />
        <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3" strokeLinecap="round"
          className={cn("transition-[stroke-dashoffset] duration-1000 ease-linear", urgent ? "stroke-destructive" : "stroke-brass")}
          strokeDasharray={c} strokeDashoffset={c * (1 - remaining / period)} />
      </svg>
      <span className={cn("absolute inset-0 flex items-center justify-center text-xs font-semibold tabular-nums", urgent ? "text-destructive" : "text-muted-foreground")}>{remaining}</span>
    </div>
  );
}

// 和墨藍／黃銅協調的低飽和色
const COLORS = ["bg-[#2f4f7f]", "bg-[#2e6f68]", "bg-[#7a4a6e]", "bg-[#9a6a24]", "bg-[#55703d]", "bg-[#8a4b3a]", "bg-[#4b5e8c]", "bg-[#3e6a86]"];

export function Avatar({ name }: { name: string }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl font-display text-lg font-bold text-white", COLORS[h % COLORS.length])}>
      {(name.trim()[0] || "?").toUpperCase()}
    </div>
  );
}
