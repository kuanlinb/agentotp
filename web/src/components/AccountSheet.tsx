import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Activity, BellRing, Download, Loader2, Lock, LogOut, Share2, Trash2, UserMinus, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { api, errorMessage } from "@/lib/api";
import { currentSubscription, enablePush } from "@/lib/push";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Row, DetailDialog } from "@/pages/Activity";
import type { ActivityEntry } from "@/lib/activity";
import { useMe } from "@/App";
import { useT } from "@/i18n";
import { accountMsgs } from "@/i18n/account";
import type { VaultAccount } from "@/pages/Vault";

export function AccountSheet({ account, onClose, onChanged }: { account: VaultAccount | null; onClose: () => void; onChanged: () => void }) {
  return (
    <Sheet open={!!account} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="max-h-[92dvh] overflow-y-auto rounded-t-3xl pb-[max(env(safe-area-inset-bottom),1.5rem)] sm:inset-x-0 sm:bottom-4 sm:mx-auto sm:w-full sm:max-w-xl sm:rounded-3xl sm:border" onOpenAutoFocus={(e) => e.preventDefault()}>
        {account && <Body a={account} onClose={onClose} onChanged={onChanged} />}
      </SheetContent>
    </Sheet>
  );
}

function Body({ a, onClose, onChanged }: { a: VaultAccount; onClose: () => void; onChanged: () => void }) {
  const { me } = useMe();
  const t = useT(accountMsgs);
  const [issuer, setIssuer] = useState(a.issuer);
  const [label, setLabel] = useState(a.label);
  const [approval, setApproval] = useState(a.require_approval);
  const [notify, setNotify] = useState(!!a.notify_access);
  const [users, setUsers] = useState<{ id: string; display_name: string }[]>([]);
  const [exported, setExported] = useState<{ uri: string; qr: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pick, setPick] = useState("");
  const [recent, setRecent] = useState<ActivityEntry[] | null>(null);
  const [openEntry, setOpenEntry] = useState<ActivityEntry | null>(null);

  useEffect(() => {
    if (a.mine) api<{ users: { id: string; display_name: string }[] }>("GET", "/app-api/users").then((r) => setUsers(r.users)).catch(() => {});
    api<{ entries: ActivityEntry[] }>("GET", `/app-api/accounts/${a.id}/activity`).then((r) => setRecent(r.entries)).catch(() => setRecent([]));
  }, [a.mine, a.id]);

  const recentSection = (
    <section>
      <p className="flex items-center gap-1.5 font-medium"><Activity className="size-4" /> {t.recentTitle}</p>
      <p className="mt-1 text-sm text-muted-foreground">{t.recentHint}</p>
      {!recent ? (
        <Loader2 className="mt-3 size-4 animate-spin text-muted-foreground" />
      ) : recent.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">{t.noRecords}</p>
      ) : (
        <ul className="mt-3 divide-y overflow-hidden rounded-xl border">
          {recent.map((e) => <Row key={e.id} e={e} compact onOpen={() => setOpenEntry(e)} />)}
        </ul>
      )}
      <DetailDialog e={openEntry} onClose={() => setOpenEntry(null)} />
    </section>
  );

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string, close = false): Promise<boolean> => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      onChanged();
      if (close) onClose();
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const sharedIds = new Set(a.shared_with.map((s) => s.id));

  // 核准和取碼通知都靠推播；沒有任何一台裝置開著就提醒，不然 AI 來要碼時根本不會知道
  // （手機開了就夠了：只看這台的話，在電腦上打開「先問我」會誤報）
  const checkPush = async () => {
    if (await currentSubscription().catch(() => null)) return;
    const others = await api<{ devices: unknown[] }>("GET", "/app-api/push/devices").then((r) => r.devices.length, () => 0);
    if (others > 0) return;
    toast.warning(t.pushMissing, {
      duration: 12000,
      action: { label: t.pushEnableNow, onClick: () => { enablePush().then(() => toast.success(t.pushEnabled), (e) => toast.error(errorMessage(e))); } },
    });
  };

  return (
    <>
      <SheetHeader>
        <SheetTitle>{a.issuer}</SheetTitle>
        <SheetDescription>{a.mine ? (a.label || t.yourAccount) : t.sharedWithYou(a.owner_name)}</SheetDescription>
      </SheetHeader>
      <div className="space-y-6 px-4">
        {a.mine ? (
          <>
            <section className="space-y-3">
              <div className="space-y-1.5"><Label htmlFor="acct-issuer">{t.issuer}</Label><Input id="acct-issuer" value={issuer} onChange={(e) => setIssuer(e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="acct-label">{t.account}</Label><Input id="acct-label" value={label} onChange={(e) => setLabel(e.target.value)} /></div>
              {(issuer !== a.issuer || label !== a.label) && (
                <Button size="sm" disabled={busy === "save"} onClick={() => run("save", () => api("PATCH", `/app-api/accounts/${a.id}`, { issuer, label }), t.saved)}>
                  {busy === "save" && <Loader2 className="animate-spin" />} {t.save}
                </Button>
              )}
            </section>
            <Separator />
            <section className="flex items-start justify-between gap-4">
              <div>
                <p className="flex items-center gap-1.5 font-medium"><Lock className="size-4 text-warning" /> {t.approvalTitle}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t.approvalHint}</p>
                {/* 關掉會跳 Passkey：先講，免得突然跳出來嚇到人 */}
                {approval && <p className="mt-1 text-xs text-muted-foreground" data-testid="approval-off-note">{t.offNeedsCheck}</p>}
              </div>
              <Switch checked={approval} disabled={busy === "approval"} aria-label={t.approvalTitle} onCheckedChange={(v) => {
                setApproval(v);
                run("approval", () => api("PATCH", `/app-api/accounts/${a.id}`, { require_approval: v }), v ? t.approvalOn : t.approvalOff)
                  .then((ok) => { if (!ok) setApproval(!v); else if (v) checkPush(); });
              }} />
            </section>
            <section className="flex items-start justify-between gap-4">
              <div>
                <p className="flex items-center gap-1.5 font-medium"><BellRing className="size-4" /> {t.notifyTitle}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t.notifyHint}</p>
                {notify && <p className="mt-1 text-xs text-muted-foreground">{t.offNeedsCheck}</p>}
              </div>
              <Switch checked={notify} disabled={busy === "notify"} aria-label={t.notifyTitle} onCheckedChange={(v) => {
                setNotify(v);
                run("notify", () => api("PATCH", `/app-api/accounts/${a.id}`, { notify_access: v }), v ? t.notifyOn : t.notifyOff)
                  .then((ok) => { if (!ok) setNotify(!v); else if (v) checkPush(); });
              }} />
            </section>
            <Separator />
            <section>
              <p className="flex items-center gap-1.5 font-medium"><Share2 className="size-4" /> {t.shareTitle}</p>
              <p className="mt-1 text-sm text-muted-foreground">{t.shareHint}</p>
              {a.shared_with.length > 0 && (
                <ul className="mt-3 space-y-2">
                  {a.shared_with.map((u) => (
                    <li key={u.id} className="flex items-center justify-between rounded-xl border px-3 py-2">
                      <span>{u.name}{u.pending && <span className="ml-2 text-xs text-muted-foreground">{t.sharePending}</span>}</span>
                      <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => run(`un-${u.id}`, () => api("DELETE", `/app-api/accounts/${a.id}/shares/${u.id}`), t.unshared(u.name))}>
                        <UserMinus /> {t.unshare}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {users.filter((u) => !sharedIds.has(u.id)).length === 0 ? (
                users.length === 0 && <p className="mt-3 text-sm text-muted-foreground">{me?.role === "admin" ? t.noOtherUsersAdmin : t.noOtherUsers}</p>
              ) : (
                <div className="mt-3 flex gap-2">
                  <Select value={pick} onValueChange={setPick}>
                    <SelectTrigger className="flex-1" aria-label={t.pickAria}><SelectValue placeholder={t.pickPlaceholder} /></SelectTrigger>
                    <SelectContent>
                      {users.filter((u) => !sharedIds.has(u.id)).map((u) => <SelectItem key={u.id} value={u.id}>{u.display_name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button disabled={!pick || !!busy} onClick={() => {
                    const u = users.find((x) => x.id === pick);
                    run("share", () => api("POST", `/app-api/accounts/${a.id}/shares`, { user_id: pick }), t.shared(u?.display_name)).then((ok) => ok && setPick(""));
                  }}>
                    {busy === "share" ? <Loader2 className="animate-spin" /> : <UserPlus />} {t.share}
                  </Button>
                </div>
              )}
            </section>
            <Separator />
            {recentSection}
            <Separator />
            <section className="space-y-3">
              {exported ? (
                <div className="rounded-2xl border p-4 text-center">
                  <img src={exported.qr} alt={t.exportAlt} className="mx-auto size-56 rounded-lg bg-white p-2" />
                  <p className="mt-3 text-sm text-muted-foreground">{t.exportHint}</p>
                </div>
              ) : (
                <Button variant="outline" className="w-full" disabled={busy === "export"} onClick={() => run("export", async () => {
                  const r = await api<{ uri: string }>("POST", `/app-api/accounts/${a.id}/export`);
                  setExported({ uri: r.uri, qr: await QRCode.toDataURL(r.uri, { margin: 1, width: 448 }) });
                })}>
                  {busy === "export" ? <Loader2 className="animate-spin" /> : <Download />} {t.exportBtn}
                </Button>
              )}
              <Button variant="destructive" className="w-full" disabled={busy === "delete"} onClick={() => {
                if (!confirm(t.confirmDelete(a.issuer))) return;
                run("delete", () => api("DELETE", `/app-api/accounts/${a.id}`), t.deleted, true);
              }}>
                {busy === "delete" ? <Loader2 className="animate-spin" /> : <Trash2 />} {t.deleteBtn}
              </Button>
            </section>
          </>
        ) : (
          <>
          {recentSection}
          <Separator />
          <section className="space-y-3">
            <p className="text-sm text-muted-foreground">{t.ownedBy(a.owner_name)}{a.require_approval ? t.needsApproval : ""}</p>
            <Button variant="ghost" size="sm" className="text-destructive" onClick={() => {
              if (!confirm(t.confirmLeave(a.issuer))) return;
              run("leave", () => api("DELETE", `/app-api/accounts/${a.id}/shares/${me!.id}`), t.removed, true);
            }}>
              <LogOut /> {t.leave}
            </Button>
          </section>
          </>
        )}
      </div>
    </>
  );
}
