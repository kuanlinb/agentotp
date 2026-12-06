import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bot, CheckCircle2, CircleDashed, Clock, Download, Eye, KeyRound, MapPin, ShieldAlert, TimerOff, User, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorMessage } from "@/lib/api";
import { PageHeader, useMe } from "@/App";
import { dateTime } from "@/lib/time";
import { intlLocale, useLocale, useT } from "@/i18n";
import { activityMsgs } from "@/i18n/activity";
import { cn } from "@/lib/utils";
import { type ActivityEntry, deviceText, eventText, isCodeEvent, placeText } from "@/lib/activity";

/** 伺服器其實還回傳了這幾個欄位，用來判斷「是不是我自己」和合併同一個要求的紀錄 */
type Entry = ActivityEntry & { request_state?: string | null; actor_user_id?: string | null; connection_id?: string | null; account_id?: string | null };

/** 由人按下的「拒絕」：動作本身成功（outcome=ok），但意思是拒絕，不能顯示綠色勾勾 */
const DENY_EVENTS = new Set(["approval.deny", "connection.oauth_deny"]);
type Result = "ok" | "pending" | "denied" | "expired" | "gone";
/** 「要求允許」看要求現在的狀態：被允許、被拒絕、過期沒人回應；要求已經清掉（30 天後）就不標結果 */
const REQUEST_RESULT: Record<string, Result> = { pending: "pending", approved: "ok", consumed: "ok", denied: "denied", expired: "expired" };
const resultOf = (e: Entry): Result =>
  e.event === "approval.request" ? REQUEST_RESULT[e.request_state ?? ""] ?? "gone"
    : e.outcome === "pending" ? "pending" : e.outcome !== "ok" || DENY_EVENTS.has(e.event) ? "denied" : "ok";
const RESULT_ICON = { ok: CheckCircle2, pending: Clock, denied: XCircle, expired: TimerOff, gone: CircleDashed };
const RESULT_COLOR = { ok: "text-success", pending: "text-warning", denied: "text-destructive", expired: "text-muted-foreground", gone: "text-muted-foreground/60" };
function resultText(t: typeof activityMsgs.en, e: Entry, r: Result): string {
  if (e.event === "approval.request") return { ok: t.reqApproved, pending: t.resultPending, denied: t.reqDenied, expired: t.reqExpired, gone: t.reqGone }[r];
  if (DENY_EVENTS.has(e.event)) return t.outcomeDenied;
  return r === "ok" ? t.resultOk : r === "pending" ? t.resultPending : t.resultDenied;
}

function parseDetail(e: Entry): Record<string, unknown> {
  try { return e.detail ? JSON.parse(e.detail) : {}; } catch { return {}; }
}

/** 帳號名稱；帳號被刪掉時，從紀錄的 detail 拿當時的名稱 */
function accountOf(e: Entry): string {
  if (e.account_issuer) return `${e.account_issuer}${e.account_label ? ` · ${e.account_label}` : ""}`;
  const d = parseDetail(e);
  return typeof d.issuer === "string" ? d.issuer : "";
}

/** 誰：看紀錄的人自己就不重複自己的名字 */
function whoLabel(t: typeof activityMsgs.en, e: Entry, meId?: string): string {
  const mine = !!meId && e.actor_user_id === meId;
  if (e.actor_type === "connection") {
    const kind = e.connection_kind === "token" ? t.kindToken : t.kindConnector;
    const name = e.connection_name ?? t.deleted;
    return mine ? t.whoOwn(kind, name) : t.who(e.actor_name ?? "?", kind, name);
  }
  if (e.actor_type === "user") return mine ? t.you : e.actor_name || t.unknown;
  return e.actor_name || t.system;
}

/** 做了什麼：有帳號就把帳號寫進句子；被擋下又沒有帳號的，說明原因（例如找不到哪個名稱） */
function eventLabel(t: typeof activityMsgs.en, e: Entry, withAccount: boolean, names?: Map<string, string>): string {
  const acct = withAccount ? accountOf(e) : "";
  if (withAccount && e.event === "account.add") {
    // 一次可能加好幾個帳號：紀錄只存 id，名稱從目前看得到的帳號查
    const d = parseDetail(e);
    const ids = Array.isArray(d.ids) ? (d.ids as string[]) : [];
    const found = ids.map((id) => names?.get(id)).filter((x): x is string => !!x);
    const n = Number(d.count) || ids.length;
    if (n === 1 && found.length === 1) return t.addedOne(found[0]);
    if (n > 0) return t.addedMany(n, found.join(t.listSep));
  }
  if (withAccount && e.event.startsWith("connection.")) {
    const d = parseDetail(e);
    const c = e.connection_name ?? (typeof d.client === "string" ? d.client : typeof d.name === "string" ? d.name : "");
    const withC = c && t.eventsC[e.event];
    if (withC) return withC(c);
  }
  if (e.event === "code.issue") {
    const r = e.outcome === "ok" ? "ok" : e.outcome === "pending" ? "pending" : "denied";
    if (acct) return r === "ok" ? t.issueOkA(acct) : r === "pending" ? t.issuePendingA(acct) : t.issueDeniedA(acct);
    const base = eventText(e);
    if (r !== "denied" || accountOf(e)) return base;
    const why = String(parseDetail(e).reason ?? "");
    const q = why.replace(/^[a-z_]+:\s*/, "");
    if (why.startsWith("not_found:")) return base + t.whyNotFound(q);
    if (why.startsWith("ambiguous:")) return base + t.whyAmbiguous(q);
    if (why === "rate_limited") return base + t.whyRateLimited;
    if (why === "approval_quota") return base + t.whyQuota;
    return base;
  }
  const withA = acct && t.eventsA[e.event];
  if (withA) return withA(acct);
  return eventText(e) + (acct ? t.quotedAccount(acct) : "");
}

/** AI 被拒後又重試，會連續留下好幾筆「取碼被拒絕」：同一個連線、同一個帳號、10 分鐘內的併成一列 */
function groupEntries(list: Entry[]): { e: Entry; count: number }[] {
  const out: { e: Entry; count: number }[] = [];
  for (const e of list) {
    const last = out[out.length - 1];
    const same = last && e.event === "code.issue" && last.e.event === "code.issue" && e.outcome === "denied" && last.e.outcome === "denied"
      && e.connection_id === last.e.connection_id && (e.account_id ?? null) === (last.e.account_id ?? null)
      && (e.account_id || (e.detail ?? "") === (last.e.detail ?? "")) && Math.abs(last.e.ts - e.ts) <= 600;
    if (same) last.count++;
    else out.push({ e, count: 1 });
  }
  return out;
}

const KIND_KEYS = ["", "codes", "ai", "people", "problems"] as const;
const KIND_LABEL = { "": "all", codes: "codes", ai: "ai", people: "people", problems: "problems" } as const;

export function ActivityPage() {
  const t = useT(activityMsgs);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [more, setMore] = useState(true);
  const [kind, setKind] = useState("");
  const [account, setAccount] = useState("all");
  const [accounts, setAccounts] = useState<{ id: string; issuer: string; label: string }[]>([]);
  const [open, setOpen] = useState<Entry | null>(null);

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
      const r = await api<{ entries: Entry[] }>("GET", `/app-api/audit?${query(before)}`);
      if (mine !== seq.current) return; // 篩選已經換了，丟掉舊結果
      setEntries((prev) => (before && prev ? [...prev, ...r.entries] : r.entries));
      setMore(r.entries.length === 50);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, [query]);

  useEffect(() => { setEntries(null); load(); }, [load]);
  const rows = useMemo(() => (entries ? groupEntries(entries) : null), [entries]);
  const names = useMemo(() => new Map(accounts.map((a) => [a.id, `${a.issuer}${a.label ? ` · ${a.label}` : ""}`])), [accounts]);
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
        {/* 換行排列：手機上不會被切掉一半（「需要留意」原本只露出「Needs a…」） */}
        <div className="flex flex-wrap gap-2" role="tablist" aria-label={t.filterType}>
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

      {!rows ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>
      ) : rows.length === 0 ? (
        <p className="rounded-2xl border border-dashed py-10 text-center text-muted-foreground">{t.empty}</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
          {rows.map(({ e, count }) => <Row key={e.id} e={e} count={count} names={names} onOpen={() => setOpen(e)} />)}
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

function iconFor(e: Entry) {
  if (e.event === "code.view" || e.event === "code.copy") return Eye;
  if (e.event === "code.issue") return KeyRound;
  if (e.actor_type === "connection") return Bot;
  if (e.event.startsWith("approval")) return ShieldAlert;
  return User;
}

export function Row({ e, onOpen, compact = false, count = 1, names }: { e: Entry; onOpen?: () => void; compact?: boolean; count?: number; names?: Map<string, string> }) {
  const t = useT(activityMsgs);
  const { me } = useMe();
  const Icon = iconFor(e);
  const result = resultOf(e);
  const Outcome = RESULT_ICON[result];
  const place = placeText({ country: e.country, city: e.city, network: null });
  return (
    <li>
      <button onClick={onOpen} className="flex w-full items-start gap-3 p-3.5 text-left hover:bg-accent/40" disabled={!onOpen}>
        <div className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg",
          e.actor_type === "connection" ? "bg-brass-soft text-brass" : isCodeEvent(e.event) ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground")}>
          <Icon className="size-4" />
        </div>
        <div className="min-w-0 flex-1 text-sm">
          <p><b className="font-semibold">{whoLabel(t, e, me?.id)}</b>{t.whoSep}{eventLabel(t, e, !compact, names)}{count > 1 ? t.times(count) : ""}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {dateTime(e.ts)}{place ? ` · ${place}` : e.ip ? ` · ${e.ip}` : ""}
          </p>
        </div>
        <Outcome aria-hidden data-result={result} className={cn("mt-1 size-4 shrink-0", RESULT_COLOR[result])} />
        <span className="sr-only">{resultText(t, e, result)}</span>
      </button>
    </li>
  );
}

export function DetailDialog({ e, onClose }: { e: Entry | null; onClose: () => void }) {
  const t = useT(activityMsgs);
  const { locale } = useLocale();
  const { me } = useMe();
  if (!e) return null;
  const where = placeText({ country: e.country, city: e.city, network: null });
  const items: [string, string | null | undefined, boolean?][] = [
    [t.fTime, new Date(e.ts * 1000).toLocaleString(intlLocale(locale))],
    [t.fWho, whoLabel(t, e, me?.id)],
    [t.fWhat, eventLabel(t, e, false)],
    [t.fAccount, accountOf(e) || null],
    [t.fResult, resultText(t, e, resultOf(e))],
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
