import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, CheckCircle2, Clock, Download, Eye, KeyRound, MapPin, ShieldAlert, User, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { PageHeader } from "@/App";
import { dateTime } from "@/lib/time";
import { intlLocale, useLocale, useT } from "@/i18n";
import { activityMsgs } from "@/i18n/activity";
import { cn } from "@/lib/utils";
import { type ActivityEntry, deviceText, eventText, isCodeEvent, placeText, whoText } from "@/lib/activity";

const KIND_KEYS = ["", "codes", "ai", "people", "problems"] as const;
const KIND_LABEL = { "": "all", codes: "codes", ai: "ai", people: "people", problems: "problems" } as const;

export function ActivityPage() {
  const t = useT(activityMsgs);
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [more, setMore] = useState(true);
  const [kind, setKind] = useState("");
  const [account, setAccount] = useState("all");
  const [accounts, setAccounts] = useState<{ id: string; issuer: string; label: string }[]>([]);
  const [open, setOpen] = useState<ActivityEntry | null>(null);

  const query = useCallback((before?: number) => {
    const p = new URLSearchParams();
    if (kind) p.set("kind", kind);
    if (account !== "all") p.set("account", account);
    if (before) p.set("before", String(before));
    return p.toString();
  }, [kind, account]);

  const seq = useRef(0);
  const load = useCallback(async (before?: number) => {
    const mine = ++seq.current;
    try {
      const r = await api<{ entries: ActivityEntry[] }>("GET", `/app-api/audit?${query(before)}`);
      if (mine !== seq.current) return; // 篩選已經換了，丟掉舊結果
      setEntries((prev) => (before && prev ? [...prev, ...r.entries] : r.entries));
      setMore(r.entries.length === 50);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, [query]);

  useEffect(() => { setEntries(null); load(); }, [load]);
  useEffect(() => {
    api<{ accounts: { id: string; issuer: string; label: string }[] }>("GET", "/app-api/accounts").then((r) => setAccounts(r.accounts)).catch(() => {});
  }, []);

  return (
    <>
      <PageHeader
        title={t.title}
        subtitle={t.subtitle}
        action={
          <Button variant="outline" size="sm" className="rounded-full" asChild>
            <a href={`/app-api/audit.csv?${query()}`} download><Download /> {t.export}</a>
          </Button>
        }
      />
      <div className="mb-4 space-y-3">
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="tablist" aria-label={t.filterType}>
          {KIND_KEYS.map((k) => (
            <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
              className={cn("shrink-0 rounded-full border px-3.5 py-1.5 text-sm transition-colors",
                kind === k ? "border-transparent bg-foreground text-background" : "bg-card text-muted-foreground hover:text-foreground")}>
              {t.kinds[KIND_LABEL[k]]}
            </button>
          ))}
        </div>
        {accounts.length > 0 && (
          <Select value={account} onValueChange={setAccount}>
            <SelectTrigger className="w-full rounded-xl bg-card sm:w-72" aria-label={t.filterAccount}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t.allAccounts}</SelectItem>
              {accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.issuer}{a.label ? ` · ${a.label}` : ""}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>

      {!entries ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>
      ) : entries.length === 0 ? (
        <p className="rounded-2xl border border-dashed py-10 text-center text-muted-foreground">{t.empty}</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
          {entries.map((e) => <Row key={e.id} e={e} onOpen={() => setOpen(e)} />)}
        </ul>
      )}
      {entries && more && (
        <Button variant="ghost" className="mt-3 w-full" onClick={() => load(entries[entries.length - 1].id)}>{t.loadMore}</Button>
      )}
      <p className="mt-4 text-center text-xs text-muted-foreground">
        {t.footer}
      </p>
      <DetailDialog e={open} onClose={() => setOpen(null)} />
    </>
  );
}

function iconFor(e: ActivityEntry) {
  if (e.event === "code.view" || e.event === "code.copy") return Eye;
  if (e.event === "code.issue") return KeyRound;
  if (e.actor_type === "connection") return Bot;
  if (e.event.startsWith("approval")) return ShieldAlert;
  return User;
}

export function Row({ e, onOpen, compact = false }: { e: ActivityEntry; onOpen?: () => void; compact?: boolean }) {
  const t = useT(activityMsgs);
  const Icon = iconFor(e);
  const Outcome = e.outcome === "ok" ? CheckCircle2 : e.outcome === "pending" ? Clock : XCircle;
  const account = !compact && e.account_issuer ? t.quotedAccount(`${e.account_issuer}${e.account_label ? ` · ${e.account_label}` : ""}`) : "";
  const place = placeText({ country: e.country, city: e.city, network: null });
  return (
    <li>
      <button onClick={onOpen} className="flex w-full items-start gap-3 p-3.5 text-left hover:bg-accent/40" disabled={!onOpen}>
        <div className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg",
          e.actor_type === "connection" ? "bg-brass-soft text-brass" : isCodeEvent(e.event) ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground")}>
          <Icon className="size-4" />
        </div>
        <div className="min-w-0 flex-1 text-sm">
          <p><b className="font-semibold">{whoText(e)}</b> {eventText(e)}{account}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {dateTime(e.ts)}{place ? ` · ${place}` : e.ip ? ` · ${e.ip}` : ""}
          </p>
        </div>
        <Outcome aria-hidden className={cn("mt-1 size-4 shrink-0",
          e.outcome === "ok" ? "text-success" : e.outcome === "pending" ? "text-warning" : "text-destructive")} />
        <span className="sr-only">{e.outcome === "ok" ? t.outcomeOk : e.outcome === "pending" ? t.outcomePending : t.outcomeDenied}</span>
      </button>
    </li>
  );
}

export function DetailDialog({ e, onClose }: { e: ActivityEntry | null; onClose: () => void }) {
  const t = useT(activityMsgs);
  const { locale } = useLocale();
  if (!e) return null;
  const where = placeText({ country: e.country, city: e.city, network: null });
  const items: [string, string | null | undefined, boolean?][] = [
    [t.fTime, new Date(e.ts * 1000).toLocaleString(intlLocale(locale))],
    [t.fWho, whoText(e)],
    [t.fWhat, eventText(e)],
    [t.fAccount, e.account_issuer ? `${e.account_issuer}${e.account_label ? ` · ${e.account_label}` : ""}` : null],
    [t.fResult, e.outcome === "ok" ? t.resultOk : e.outcome === "pending" ? t.resultPending : t.resultDenied],
    [t.fIp, e.ip],
    [t.fPlace, where || null],
    [t.fNetwork, e.network],
    [t.fDevice, deviceText(e.ua)],
    [t.fUa, e.ua, true],
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><MapPin className="size-4 text-brass" />{t.detailTitle}</DialogTitle>
          <DialogDescription>{t.detailDesc}</DialogDescription>
        </DialogHeader>
        <dl className="space-y-2 text-sm">
          {items.filter(([, v]) => v).map(([k, v, mono]) => (
            <div key={k} className="grid grid-cols-[6.5rem_1fr] gap-2">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className={cn("min-w-0 break-words", mono && "font-mono text-xs")}>{v}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
