// 備份（下載加密備份、Google Authenticator 匯出、純文字）、從備份還原、管理員換金鑰
import { useEffect, useRef, useState } from "react";
import { Download, KeyRound, Loader2, QrCode, ScrollText } from "lucide-react";
import QRCode from "qrcode";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, errorMessage } from "@/lib/api";
import { tr, useT } from "@/i18n";
import { common } from "@/i18n/common";
import { backupMsgs } from "@/i18n/backup";
import { BackupError, decryptBackup, encryptBackup, gaCompatible, toMigrationUris, toOtpauth } from "@shared/backup";
import type { OtpParams } from "@shared/otp";

const today = () => new Date().toISOString().slice(0, 10);

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function fetchAccounts(): Promise<OtpParams[]> {
  const r = await api<{ accounts: OtpParams[]; failed?: { issuer: string; label: string }[] }>("POST", "/app-api/export");
  if (r.failed?.length) toast.warning(tr(backupMsgs).exportSkipped(r.failed.map((f) => f.issuer).join(", ")));
  return r.accounts;
}

export function BackupActions() {
  const t = useT(backupMsgs);
  const c = useT(common);
  const [dialog, setDialog] = useState<"pass" | "text" | "ga" | null>(null);
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [busy, setBusy] = useState(false);
  const [qrs, setQrs] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [skipped, setSkipped] = useState(0);

  const close = () => { setDialog(null); setPass(""); setPass2(""); };

  const passError = pass.length < 10 ? t.passShort : pass !== pass2 ? t.passMismatch : null;

  const saveEncrypted = async () => {
    setBusy(true);
    try {
      const accounts = await fetchAccounts();
      if (!accounts.length) { toast.info(t.empty); return; }
      const file = await encryptBackup(accounts, pass);
      download(`agentotp-${today()}.backup.json`, JSON.stringify(file, null, 2), "application/json");
      toast.success(t.saved(accounts.length));
      close();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const saveText = async () => {
    setBusy(true);
    try {
      const accounts = await fetchAccounts();
      if (!accounts.length) { toast.info(t.empty); return; }
      download(`agentotp-${today()}-otpauth.txt`, accounts.map(toOtpauth).join("\n") + "\n", "text/plain");
      close();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const showGa = async () => {
    setBusy(true);
    try {
      const accounts = await fetchAccounts();
      if (!accounts.length) { toast.info(t.empty); return; }
      setSkipped(accounts.filter((a) => !gaCompatible(a)).length);
      setQrs(await Promise.all(toMigrationUris(accounts).map((u) => QRCode.toDataURL(u, { margin: 2, width: 320 }))));
      setPage(0);
      setDialog("ga");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Button variant="outline" onClick={() => setDialog("pass")}><Download /> {t.encrypted}</Button>
        <Button variant="outline" disabled={busy} onClick={showGa}>{busy && dialog === null ? <Loader2 className="animate-spin" /> : <QrCode />} {t.ga}</Button>
        <Button variant="ghost" onClick={() => setDialog("text")}><ScrollText /> {t.text}</Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t.limit}</p>

      <Dialog open={dialog === "pass"} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.passTitle}</DialogTitle>
            <DialogDescription>{t.passDesc}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5"><Label htmlFor="bk-pass">{t.pass}</Label><Input id="bk-pass" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></div>
            <div className="grid gap-1.5"><Label htmlFor="bk-pass2">{t.pass2}</Label><Input id="bk-pass2" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} /></div>
            {pass && passError && <p className="text-sm text-muted-foreground">{passError}</p>}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={close}>{c.cancel}</Button>
            <Button disabled={!!passError || busy} onClick={saveEncrypted}>{busy ? <><Loader2 className="animate-spin" /> {t.encrypting}</> : t.download}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "text"} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.textTitle}</DialogTitle>
            <DialogDescription>{t.textDesc}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={close}>{c.cancel}</Button>
            <Button variant="destructive" disabled={busy} onClick={saveText}>{busy && <Loader2 className="animate-spin" />} {t.textConfirm}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "ga"} onOpenChange={(o) => { if (!o) { close(); setQrs([]); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.gaTitle}</DialogTitle>
            <DialogDescription>{t.gaDesc}</DialogDescription>
          </DialogHeader>
          {qrs[page] && <img src={qrs[page]} alt={t.gaPage(page + 1, qrs.length)} className="mx-auto w-64 rounded-xl bg-white p-2" />}
          {qrs.length > 1 && (
            <div className="flex items-center justify-between">
              <Button variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>{t.prev}</Button>
              <span className="text-sm text-muted-foreground">{t.gaPage(page + 1, qrs.length)}</span>
              <Button variant="ghost" disabled={page === qrs.length - 1} onClick={() => setPage(page + 1)}>{t.next}</Button>
            </div>
          )}
          {skipped > 0 && <p className="text-sm text-muted-foreground">{t.gaSkipped(skipped)}</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 新增帳號視窗的「備份檔」分頁 */
export function RestoreForm({ onDone }: { onDone: (created: number) => void }) {
  const t = useT(backupMsgs);
  const [file, setFile] = useState<File | null>(null);
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // 中途失敗後再按一次，從還沒加的那批繼續，不會重複
  const sent = useRef(0);
  const created = useRef(0);

  const restore = async () => {
    if (!file) return;
    setBusy(true);
    try {
      let parsed: unknown;
      try { parsed = JSON.parse(await file.text()); } catch { throw new BackupError("bad_backup", "not json"); }
      const uris = (await decryptBackup(parsed, pass)).map(toOtpauth);
      // 伺服器每次最多收 40 個
      for (; sent.current < uris.length; sent.current += 40) {
        const r = await api<{ created: unknown[] }>("POST", "/app-api/accounts", { uris: uris.slice(sent.current, sent.current + 40) });
        created.current += r.created.length;
      }
      toast.success(t.restored(created.current));
      onDone(created.current);
    } catch (e) {
      const code = (e as BackupError).code;
      setProblem(code === "bad_backup" ? t.badFileNext : code === "wrong_passphrase" ? t.wrongPassNext : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">{t.restoreDesc}</p>
      <div className="grid gap-1.5">
        <Label htmlFor="rs-file">{t.file}</Label>
        <Input id="rs-file" type="file" accept=".json,application/json" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setProblem(null); sent.current = created.current = 0; }} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="rs-pass">{t.pass}</Label>
        <Input id="rs-pass" type="password" autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} />
      </div>
      <Button disabled={!file || !pass || busy} onClick={restore}>
        {busy ? <><Loader2 className="animate-spin" /> {t.restoring}</> : t.restore}
      </Button>
      {problem && <p role="alert" className="text-sm text-warning">{problem}</p>}
    </div>
  );
}

/** 管理員：金鑰版本與重新加密 */
export function KeysPanel() {
  const t = useT(backupMsgs);
  const [info, setInfo] = useState<{
    current: string; versions: { key_version: string; n: number; readable?: boolean }[]; push_key_stale?: boolean; push_key_readable?: boolean;
  } | null>(null);
  const [left, setLeft] = useState<number | null>(null);

  const load = () => api<typeof info>("GET", "/app-api/admin/keys").then(setInfo).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!info) return null;
  const old = info.versions.filter((v) => v.key_version !== info.current);
  const stale = old.filter((v) => v.readable !== false).reduce((s, v) => s + v.n, 0);
  const unreadable = old.filter((v) => v.readable === false).reduce((s, v) => s + v.n, 0);
  const pushStale = !!info.push_key_stale && info.push_key_readable !== false;

  const rekey = async () => {
    try {
      setLeft(stale);
      let r: { done: number; failed: number; unreadable: number; push_key_failed: boolean; remaining: number; scanned: number; next: string | null };
      let after: string | null = null;
      let failed = 0;
      // 至少呼叫一次：只有推播金鑰要重新加密時，帳號數是 0。用游標往後翻，解不開的那幾筆跳過，翻到底就停
      do {
        r = await api<typeof r>("POST", "/app-api/admin/rekey", { after });
        failed += r.failed;
        after = r.next;
        setLeft(r.remaining - r.unreadable);
      } while (r.scanned > 0 && r.remaining - r.unreadable > 0);
      if (r.remaining === 0 && !r.push_key_failed) toast.success(t.rekeyed);
      else if (failed) toast.error(t.rekeyFailed(failed));
      else toast.error(t.keepOld);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLeft(null);
      load();
    }
  };

  return (
    <div className="grid gap-2 text-sm">
      <p className="flex items-center gap-2 font-medium"><KeyRound className="size-4" /> {t.current(info.current)}</p>
      <ul className="text-muted-foreground">
        {info.versions.map((v) => <li key={v.key_version}>{t.version(v.key_version, v.n)}</li>)}
      </ul>
      {pushStale && <p className="text-muted-foreground">{t.pushStale}</p>}
      {unreadable > 0 && <p className="text-destructive">{t.unreadable(unreadable)}</p>}
      {stale || pushStale ? (
        <Button variant="outline" disabled={left !== null} onClick={rekey}>
          {left !== null ? <><Loader2 className="animate-spin" /> {t.rekeying(left)}</> : stale ? t.rekey(stale) : t.rekeyPush}
        </Button>
      ) : unreadable ? null : <p className="text-muted-foreground">{t.allCurrent}</p>}
    </div>
  );
}
