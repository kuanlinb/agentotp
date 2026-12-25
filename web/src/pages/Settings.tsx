import { useCallback, useEffect, useState } from "react";
import { Archive, Bell, BellOff, Check, ChevronDown, ChevronRight, KeySquare, Fingerprint, Globe, Loader2, LogOut, MonitorSmartphone, Pencil, Plus, ShieldCheck, Smartphone, Trash2, UserPlus, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { addPasskey, api, errorMessage, guessDeviceName, isPhoneUa } from "@/lib/api";
import { PhoneSetupDialog } from "@/components/PhoneSetup";
import { currentSubscription, disablePush, enablePush, isIOS, isStandalone, pushSupported } from "@/lib/push";
import { relTime } from "@/lib/time";
import { PageHeader, useMe } from "@/App";
import { InstallHint } from "@/components/InstallHint";
import { CopyBlock } from "./Agents";
import { APP_NAME } from "@shared/brand";
import { LOCALES, tr, useLocale, useT, type Locale } from "@/i18n";
import { settingsMsgs } from "@/i18n/settings";
import { BackupActions, KeysPanel } from "@/components/Backup";
import { backupMsgs } from "@/i18n/backup";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

interface Passkey { cred_id: string; name: string; backed_up: number; created_at: number; last_used_at: number | null }
interface Session { id: string; created_at: number; last_seen_at: number; ip: string; ua: string; current: number }
interface PushDevice { id: string; ua: string | null; created_at: number; failures: number }

export function SettingsPage() {
  const { me, refresh } = useMe();
  const t = useT(settingsMsgs);
  const tb = useT(backupMsgs);
  const { locale, setLocale } = useLocale();
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const [devices, setDevices] = useState<PushDevice[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [changes, setChanges] = useState(0);

  const load = useCallback(async () => {
    const [p, s] = await Promise.all([
      api<{ passkeys: Passkey[] }>("GET", "/app-api/passkeys"),
      api<{ sessions: Session[] }>("GET", "/app-api/sessions"),
    ]);
    setPasskeys(p.passkeys);
    setSessions(s.sessions);
    setDevices((await api<{ devices: PushDevice[] }>("GET", "/app-api/push/devices")).devices);
    setPushOn(!!(await currentSubscription()));
  }, []);
  useEffect(() => { load().catch((e) => toast.error(errorMessage(e))); }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      await load();
      setChanges((n) => n + 1);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <PageHeader title={t.title} subtitle={me ? `${me.display_name}${me.role === "admin" ? t.admin : ""}` : undefined} />
      <div className="space-y-6">
        <InstallHint />

        <Section icon={Bell} title={t.notifTitle} desc={t.notifDesc}>
          {!pushSupported() ? (
            <p className="text-sm text-muted-foreground">{isIOS() && !isStandalone() ? t.iosAddFirst(APP_NAME) : t.pushUnsupported}</p>
          ) : pushOn ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run("ptest", async () => {
                const r = await api<{ ok: boolean; results: { ok: boolean; status: number | string }[] }>("POST", "/app-api/push/test");
                const bad = r.results.filter((x) => !x.ok);
                if (!r.results.length) throw new Error(t.noSubscription);
                if (bad.length) throw new Error(t.pushFailed(bad.length, bad.map((b) => b.status).join(t.statusSep)));
              }, t.testSent)}>
                {busy === "ptest" && <Loader2 className="animate-spin" />} {t.sendTest}
              </Button>
              <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => run("poff", disablePush, t.pushOffToast)}><BellOff /> {t.turnOff}</Button>
            </div>
          ) : (
            <Button size="sm" disabled={!!busy} onClick={() => run("pon", enablePush, t.pushOnToast)}>
              {busy === "pon" ? <Loader2 className="animate-spin" /> : <Bell />} {t.turnOnHere}
            </Button>
          )}
        </Section>

        {devices.length > 0 && (
          <Section icon={Bell} title={t.devicesTitle} desc={t.devicesDesc}>
            <ul className="space-y-2">
              {devices.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium">{describeUa(d.ua || "")}</p>
                    <p className="text-xs text-muted-foreground">{t.addedAt(relTime(d.created_at))}{d.failures ? t.failures(d.failures) : ""}</p>
                  </div>
                  <Button variant="ghost" size="icon" aria-label={t.removeDevice} disabled={!!busy}
                    onClick={() => run(`pd-${d.id}`, () => api("DELETE", `/app-api/push/devices/${d.id}`), t.removed)}>
                    <Trash2 className="text-destructive" />
                  </Button>
                </li>
              ))}
            </ul>
          </Section>
        )}

        <Section icon={Fingerprint} title="Passkey" desc={t.passkeyDesc}>
          <ul className="space-y-2">
            {passkeys.map((p) => (
              <li key={p.cred_id} className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5">
                {editing?.id === p.cred_id ? (
                  <form className="flex flex-1 items-center gap-1" onSubmit={(e) => {
                    e.preventDefault();
                    run(`mv-${p.cred_id}`, () => api("PATCH", `/app-api/passkeys/${p.cred_id}`, { name: editing.name }), t.renamed).then(() => setEditing(null));
                  }}>
                    <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} maxLength={40} autoFocus aria-label={t.passkeyName} className="h-9" />
                    <Button type="submit" variant="ghost" size="icon" aria-label={t.saveName} disabled={!editing.name.trim() || !!busy}><Check className="text-success" /></Button>
                    <Button type="button" variant="ghost" size="icon" aria-label={t.cancel} onClick={() => setEditing(null)}><X /></Button>
                  </form>
                ) : (
                  <>
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 font-medium">{p.name}{p.backed_up ? <Badge variant="secondary" className="text-[10px]">{t.synced}</Badge> : null}</p>
                      <p className="text-xs text-muted-foreground">{p.last_used_at ? t.lastUsed(relTime(p.last_used_at)) : t.createdAt(relTime(p.created_at))}</p>
                    </div>
                    <div className="flex shrink-0">
                      <Button variant="ghost" size="icon" aria-label={t.rename(p.name)} disabled={!!busy} onClick={() => setEditing({ id: p.cred_id, name: p.name })}>
                        <Pencil />
                      </Button>
                      {passkeys.length > 1 && (
                        <Button variant="ghost" size="icon" aria-label={t.remove(p.name)} disabled={!!busy}
                          onClick={() => confirm(t.confirmRemove(p.name)) && run(`rm-${p.cred_id}`, () => api("DELETE", `/app-api/passkeys/${p.cred_id}`), t.removed)}>
                          <Trash2 className="text-destructive" />
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            {!isPhoneUa() && (
              <Button size="sm" disabled={!!busy} onClick={() => setPhoneOpen(true)}><Smartphone /> {t.addPhone}</Button>
            )}
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run("addkey", () => addPasskey(guessDeviceName()), t.passkeyAdded)}>
              {busy === "addkey" ? <Loader2 className="animate-spin" /> : <Plus />} {t.addPasskey}
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{isPhoneUa() ? t.passkeyHelpPhone : t.passkeyHelp}</p>
          <p className="mt-2 text-xs text-muted-foreground">
            {t.lostAll}
            {me?.role === "admin" && <> {t.lostAllAdmin} <a href="/recover" className="underline underline-offset-4 hover:text-foreground">{t.recoverLink}</a></>}
          </p>
          <PhoneSetupDialog open={phoneOpen} onOpenChange={setPhoneOpen} onAdded={() => { load().catch(() => {}); }} />
        </Section>

        <Section icon={MonitorSmartphone} title={t.sessionsTitle} desc={t.sessionsDesc} collapsible>
          <ul className="space-y-2">
            {sessions.map((s) => (
              <li key={s.id} className="rounded-xl border px-3 py-2.5 text-sm">
                <p className="font-medium">{describeUa(s.ua)}{s.current ? <Badge className="ml-2 text-[10px]">{t.thisDevice}</Badge> : null}</p>
                <p className="text-xs text-muted-foreground">{relTime(s.last_seen_at)} · {s.ip}</p>
              </li>
            ))}
          </ul>
          {sessions.length > 1 && (
            <Button variant="outline" size="sm" className="mt-3" disabled={!!busy} onClick={() => run("rvk", () => api("POST", "/app-api/sessions/revoke-others"), t.signedOutOthers)}>
              {t.signOutOthers}
            </Button>
          )}
        </Section>

        <Section icon={Archive} title={tb.title} desc={tb.desc}>
          <BackupActions />
        </Section>

        <Section icon={Globe} title={t.langTitle}>
          <Select value={locale} onValueChange={(v) => {
            setLocale(v as Locale);
            api("PATCH", "/app-api/me", { locale: v }).catch(() => {});
          }}>
            <SelectTrigger className="w-full rounded-xl bg-card sm:w-72" aria-label={t.langTitle}><SelectValue /></SelectTrigger>
            <SelectContent>
              {LOCALES.map((l) => <SelectItem key={l.id} value={l.id}>{l.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </Section>

        {me?.role === "admin" && <AdminSection changes={changes} />}
        {me?.role === "admin" && (
          <Section icon={KeySquare} title={tb.keysTitle} desc={tb.keysDesc} collapsible>
            <KeysPanel />
            <details className="group/adv mt-4 rounded-xl border px-3 py-2.5 text-sm">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium">
                <ChevronRight className="size-4 text-muted-foreground transition-transform group-open/adv:rotate-90" />{tb.keysAdvanced}
              </summary>
              <p className="mt-2 text-muted-foreground">{tb.keysRotate}</p>
            </details>
          </Section>
        )}

        <Section icon={ShieldCheck} title={t.securityTitle} collapsible>
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>{t.sec1}</li>
            <li>{t.sec2}</li>
            <li>{t.sec3}</li>
            <li>{t.sec4}</li>
            <li>{t.sec5}</li>
          </ul>
        </Section>

        <Button variant="outline" className="w-full" onClick={async () => { await disablePush().catch(() => {}); await api("POST", "/auth/logout"); await refresh(); }}>
          <LogOut /> {t.signOut}
        </Button>
      </div>
    </>
  );
}

function describeUa(ua: string) {
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  return tr(settingsMsgs).device;
}

function Section({ icon: Icon, title, desc, children, collapsible = false }: {
  icon: typeof Bell; title: string; desc?: string; children: React.ReactNode; collapsible?: boolean;
}) {
  const t = useT(settingsMsgs);
  if (collapsible) {
    return (
      <details className="group rounded-2xl border bg-card shadow-sm">
        <summary className="flex cursor-pointer list-none items-center gap-2 p-4">
          {/* 和不能收合的區塊用同一種標題（h2 是標題字型） */}
          <h2 className="flex items-center gap-2 font-semibold"><Icon className="size-4 text-brass" />{title}</h2>
          <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
            <span className="group-open:hidden">{t.expand}</span>
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </span>
        </summary>
        <div className="-mt-2 px-4 pb-4">
          {desc && <p className="text-sm text-muted-foreground">{desc}</p>}
          <div className="mt-3">{children}</div>
        </div>
      </details>
    );
  }
  return (
    <section className="rounded-2xl border bg-card p-4 shadow-sm">
      <h2 className="flex items-center gap-2 font-semibold"><Icon className="size-4 text-brass" />{title}</h2>
      {desc && <p className="mt-1 text-sm text-muted-foreground">{desc}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

interface AdminUser { id: string; display_name: string; role: string; disabled_at: number | null; passkeys: number; accounts: number }
interface PendingInvite { id: string; kind: string; note: string | null; target_user_id: string | null; expires_at: number }

/** changes：上面的設定每改一次就加 1。移除 Passkey、登出其他裝置會作廢還沒用的邀請，清單要重新讀 */
function AdminSection({ changes }: { changes: number }) {
  const { me } = useMe();
  const t = useT(settingsMsgs);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invite, setInvite] = useState<{ url: string; title: string } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const [pending, setPending] = useState<PendingInvite[]>([]);
  const load = useCallback(() => api<{ users: AdminUser[]; invites: PendingInvite[] }>("GET", "/app-api/admin/users").then((r) => { setUsers(r.users); setPending(r.invites); }), []);
  useEffect(() => { load().catch(() => {}); }, [load, changes]);

  const create = async (body: Record<string, unknown>, title: string) => {
    setBusy(title);
    try {
      const r = await api<{ url: string }>("POST", "/app-api/admin/invites", body);
      setInvite({ url: r.url, title });
      setNote("");
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section icon={Users} title={t.usersTitle} desc={t.usersDesc}>
      <ul className="space-y-2">
        {users.map((u) => (
          <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-sm">
            <div className="min-w-0">
              <p className="font-medium">{u.display_name}{u.role === "admin" && <Badge variant="secondary" className="ml-2 text-[10px]">{t.adminBadge}</Badge>}{u.disabled_at && <Badge variant="destructive" className="ml-2 text-[10px]">{t.disabledBadge}</Badge>}</p>
              <p className="text-xs text-muted-foreground">{t.userStats(u.accounts, u.passkeys)}</p>
            </div>
            {u.id !== me?.id && (
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => create({ kind: "recovery", target_user_id: u.id }, t.recoveryOf(u.display_name))}>{t.recoveryLink}</Button>
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={async () => {
                  if (!confirm(u.disabled_at ? t.reenable(u.display_name) : t.disable(u.display_name))) return;
                  try { await api("POST", `/app-api/admin/users/${u.id}/disable`, { disabled: !u.disabled_at }); await load(); } catch (e) { toast.error(errorMessage(e)); }
                }}>{u.disabled_at ? t.enableBtn : t.disableBtn}</Button>
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={async () => {
                  try { await api("PATCH", `/app-api/admin/users/${u.id}`, { role: u.role === "admin" ? "user" : "admin" }); toast.success(t.roleChanged); await load(); } catch (e) { toast.error(errorMessage(e)); }
                }}>{u.role === "admin" ? t.removeAdmin : t.makeAdmin}</Button>
                {u.disabled_at && (
                  <Button size="sm" variant="ghost" className="text-destructive" disabled={!!busy} onClick={async () => {
                    if (!confirm(t.deleteUserConfirm(u.display_name))) return;
                    try { await api("DELETE", `/app-api/admin/users/${u.id}`); toast.success(t.userDeleted); await load(); } catch (e) { toast.error(errorMessage(e)); }
                  }}>{t.deleteUser}</Button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {pending.length > 0 && (
        <div className="mt-4">
          <p className="text-sm font-medium">{t.pendingInvites}</p>
          <ul className="mt-2 space-y-2">
            {pending.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm">
                <span className="min-w-0 truncate">{i.kind === "recovery" ? t.recoveryKind : t.inviteKind}{i.note ? ` · ${i.note}` : ""}<span className="text-muted-foreground">{t.expiresIn(relTime(i.expires_at))}</span></span>
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={async () => {
                  try { await api("DELETE", `/app-api/admin/invites/${i.id}`); toast.success(t.inviteRevoked); await load(); } catch (e) { toast.error(errorMessage(e)); }
                }}>{t.revoke}</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-4 flex gap-2">
        <div className="flex-1 space-y-1.5">
          <Label className="sr-only">{t.noteLabel}</Label>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t.notePlaceholder} maxLength={60} />
        </div>
        <Button disabled={!!busy} onClick={() => create({ kind: "join", note }, t.inviteKind)}>
          {busy === t.inviteKind ? <Loader2 className="animate-spin" /> : <UserPlus />} {t.invite}
        </Button>
      </div>
      <Dialog open={!!invite} onOpenChange={(o) => !o && setInvite(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{invite?.title}</DialogTitle>
            <DialogDescription>{t.shareDesc}</DialogDescription>
          </DialogHeader>
          {invite && <CopyBlock text={invite.url} />}
          {invite && "share" in navigator && (
            <Button variant="outline" onClick={() => navigator.share({ title: t.shareTitle(APP_NAME), url: invite.url }).catch(() => {})}>{t.shareOther}</Button>
          )}
        </DialogContent>
      </Dialog>
    </Section>
  );
}
