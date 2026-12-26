import { useEffect, useRef, useState } from "react";
import { ArchiveRestore, Camera, ClipboardPaste, ImageUp, Keyboard, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api, codeMessage, errorMessage } from "@/lib/api";
import { useT, tr } from "@/i18n";
import { addAccountMsgs } from "@/i18n/addAccount";
import { decodeImage, otpTexts } from "@/lib/qr";
import { RestoreForm } from "@/components/Backup";
import { backupMsgs } from "@/i18n/backup";

interface AddResult { created: { id: string; issuer: string }[]; failed: { code: string; message: string }[]; skipped: string[] }

export function AddAccountSheet({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; onAdded: () => void }) {
  // 手機預設用相機；電腦上 QR code 通常就在同一個螢幕，預設選圖片
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const [tab, setTab] = useState(touch ? "scan" : "image");
  const [busy, setBusy] = useState(false);
  const t = useT(addAccountMsgs);
  const tb = useT(backupMsgs);

  const submit = async (body: { uris?: string[]; manual?: Record<string, unknown> }) => {
    setBusy(true);
    try {
      const r = await api<AddResult>("POST", "/app-api/accounts", body);
      const names = r.created.map((a) => a.issuer).join(t.nameSep);
      toast.success(t.added(r.created.length, names));
      if (r.skipped.length) toast.warning(t.skipped(r.skipped.join(t.nameSep)));
      if (r.failed.length) toast.error(r.failed.map((f) => codeMessage(f.code, f.message)).join(t.failSep));
      onAdded();
      onOpenChange(false);
    } catch (e) {
      toast.error(errorMessage(e));
      return errorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  // 開著的時候，直接貼上截圖或 otpauth 連結就能加入
  useEffect(() => {
    if (!open) return;
    const onPaste = async (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) return;
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      const text = e.clipboardData?.getData("text") ?? "";
      if (file) {
        e.preventDefault();
        try {
          const found = otpTexts(await decodeImage(file));
          if (found.length) submit({ uris: found }); else toast.error(t.noQr);
        } catch { toast.error(t.cantRead); }
      } else if (/otpauth(-migration)?:\/\//.test(text)) {
        e.preventDefault();
        submit({ uris: text.split(/\s+/).filter((x) => x.startsWith("otpauth")) });
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[92dvh] overflow-y-auto rounded-t-3xl pb-[max(env(safe-area-inset-bottom),1.5rem)] sm:inset-x-0 sm:bottom-4 sm:mx-auto sm:w-full sm:max-w-xl sm:h-auto sm:max-h-[88dvh] sm:rounded-3xl sm:border">
        <SheetHeader>
          <SheetTitle>{t.title}</SheetTitle>
          <SheetDescription>{touch ? t.desc : t.descDesktop}</SheetDescription>
        </SheetHeader>
        <Tabs value={tab} onValueChange={setTab} className="px-4">
          <TabsList className="grid w-full grid-cols-5 group-data-[orientation=horizontal]/tabs:h-auto">
            <TabsTrigger className="flex-col gap-0.5 py-1.5 sm:flex-row sm:gap-1.5" value="scan"><Camera className="size-4" /><span className="text-[11px] sm:text-sm">{t.tabScan}</span></TabsTrigger>
            <TabsTrigger className="flex-col gap-0.5 py-1.5 sm:flex-row sm:gap-1.5" value="image"><ImageUp className="size-4" /><span className="text-[11px] sm:text-sm">{t.tabImage}</span></TabsTrigger>
            <TabsTrigger className="flex-col gap-0.5 py-1.5 sm:flex-row sm:gap-1.5" value="paste"><ClipboardPaste className="size-4" /><span className="text-[11px] sm:text-sm">{t.tabPaste}</span></TabsTrigger>
            <TabsTrigger className="flex-col gap-0.5 py-1.5 sm:flex-row sm:gap-1.5" value="manual"><Keyboard className="size-4" /><span className="text-[11px] sm:text-sm">{t.tabManual}</span></TabsTrigger>
            <TabsTrigger className="flex-col gap-0.5 py-1.5 sm:flex-row sm:gap-1.5" value="backup"><ArchiveRestore className="size-4" /><span className="text-[11px] sm:text-sm">{tb.file}</span></TabsTrigger>
          </TabsList>
          <TabsContent value="scan" className="pt-4">{open && tab === "scan" && <Scanner onFound={(uris) => submit({ uris })} busy={busy} />}</TabsContent>
          <TabsContent value="image" className="pt-4"><ImagePicker onFound={(uris) => submit({ uris })} busy={busy} /></TabsContent>
          <TabsContent value="paste" forceMount className="pt-4 data-[state=inactive]:hidden"><PasteForm onSubmit={(uris) => submit({ uris })} busy={busy} /></TabsContent>
          <TabsContent value="manual" forceMount className="pt-4 data-[state=inactive]:hidden"><ManualForm onSubmit={(manual) => submit({ manual })} busy={busy} /></TabsContent>
          <TabsContent value="backup" className="pt-4"><RestoreForm onDone={() => { onAdded(); onOpenChange(false); }} /></TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

function Scanner({ onFound, busy }: { onFound: (uris: string[]) => Promise<string | undefined>; busy: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<{ msg: string; detail: string } | null>(null);
  const [status, setStatus] = useState(() => tr(addAccountMsgs).openingCamera);
  const [attempt, setAttempt] = useState(0);
  const done = useRef(false);
  // 父層每次重新渲染都會給新的 onFound；放進 ref，相機才不會每秒被關掉重開
  const onFoundRef = useRef(onFound);
  onFoundRef.current = onFound;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    (async () => {
      try {
        stream = await openCamera();
        const v = video.current!;
        v.srcObject = stream;
        // iOS 有時 play() 會被打斷（AbortError），但畫面其實已經在跑；失敗就等使用者點一下畫面
        await v.play().catch(() => {});
        setStatus(tr(addAccountMsgs).aimQr);
        const scan = async () => {
          if (done.current || !v.videoWidth) { timer = setTimeout(scan, 300); return; }
          canvas.width = v.videoWidth;
          canvas.height = v.videoHeight;
          ctx.drawImage(v, 0, 0);
          try {
            const found = otpTexts(await decodeImage(ctx.getImageData(0, 0, canvas.width, canvas.height)));
            if (found.length && !done.current) {
              done.current = true;
              navigator.vibrate?.(50);
              setStatus(tr(addAccountMsgs).found);
              const failed = await onFoundRef.current(found);
              done.current = false;
              if (failed) {
                stream?.getTracks().forEach((t) => t.stop());
                setErr({ msg: failed, detail: "" });
              }
              return;
            }
          } catch { /* keep scanning */ }
          timer = setTimeout(scan, 250);
        };
        scan();
      } catch (e) {
        const name = (e as Error)?.name || "Error";
        const denied = name === "NotAllowedError" || name === "SecurityError";
        const unsupported = name === "Unsupported" || name === "NotSupportedError" || name === "TypeError";
        setErr({
          msg: denied ? tr(addAccountMsgs).camDenied : unsupported ? tr(addAccountMsgs).camUnsupported : tr(addAccountMsgs).camFailed,
          // 技術細節只在少見的錯誤時留著，方便回報
          detail: denied || unsupported ? "" : `${name}: ${(e as Error)?.message ?? ""}`.slice(0, 160),
        });
      }
    })();
    return () => { clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [attempt]);

  if (err) {
    return (
      <div className="space-y-3 rounded-xl bg-muted p-4 text-sm text-muted-foreground">
        <p>{err.msg}</p>
        {err.detail && <p className="break-all font-mono text-xs" data-testid="camera-error">{err.detail}</p>}
        <Button size="sm" variant="outline" onClick={() => { setErr(null); setStatus(tr(addAccountMsgs).openingCamera); setAttempt((n) => n + 1); }}>
          {tr(addAccountMsgs).retryCamera}
        </Button>
      </div>
    );
  }
  return (
    <div>
      <div className="relative aspect-square overflow-hidden rounded-2xl bg-black">
        <video ref={video} playsInline muted autoPlay className="size-full object-cover" onClick={(e) => e.currentTarget.play().catch(() => {})} />
        <div className="pointer-events-none absolute inset-[15%] rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
      </div>
      <p className="mt-3 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        {busy && <Loader2 className="size-4 animate-spin" />}{status}
      </p>
    </div>
  );
}

/** 先要後鏡頭；裝置不接受這個設定時，改用最基本的設定再試一次 */
async function openCamera(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error("This browser can't open the camera here"), { name: "Unsupported" });
  }
  let last: unknown;
  for (const video of [{ facingMode: { ideal: "environment" } }, true] as MediaTrackConstraints[] | true[]) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (e) {
      last = e;
      const name = (e as Error)?.name;
      if (name === "NotAllowedError" || name === "SecurityError") throw e;
    }
  }
  throw last;
}

function ImagePicker({ onFound, busy }: { onFound: (uris: string[]) => void; busy: boolean }) {
  const t = useT(addAccountMsgs);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    setProblem(null);
    try {
      const found = otpTexts(await decodeImage(file));
      if (!found.length) setProblem(t.noQrNext);
      else onFound(found);
    } catch {
      setProblem(t.cantReadNext);
    } finally {
      setReading(false);
    }
  };
  return (
    <label className="flex cursor-pointer flex-col items-center rounded-2xl border border-dashed px-6 py-12 text-center hover:bg-accent/40">
      {reading || busy ? <Loader2 className="size-8 animate-spin text-muted-foreground" /> : <ImageUp className="size-8 text-muted-foreground" />}
      <span className="mt-3 font-medium">{t.pickImage}</span>
      <span className="mt-1 text-sm text-muted-foreground">{t.pickImageHint}</span>
      <input type="file" accept="image/*" className="sr-only" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
      {problem && <span role="alert" className="mt-4 text-sm text-warning">{problem}</span>}
    </label>
  );
}

function PasteForm({ onSubmit, busy }: { onSubmit: (uris: string[]) => void; busy: boolean }) {
  const t = useT(addAccountMsgs);
  const [text, setText] = useState("");
  const uris = text.split(/\s+/).filter((t) => /^otpauth(-migration)?:\/\//i.test(t));
  return (
    <div className="space-y-3">
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} className="font-mono text-sm"
        placeholder={t.pastePlaceholder} autoComplete="off" spellCheck={false} />
      {text.trim() && !uris.length && <p className="text-sm text-warning">{t.pasteNotOtp}</p>}
      <Button className="w-full" disabled={!uris.length || busy} onClick={() => onSubmit(uris)}>
        {busy && <Loader2 className="animate-spin" />} {t.add} {t.addN(uris.length)}
      </Button>
    </div>
  );
}

function ManualForm({ onSubmit, busy }: { onSubmit: (m: Record<string, unknown>) => void; busy: boolean }) {
  const t = useT(addAccountMsgs);
  const [f, setF] = useState({ issuer: "", label: "", secret: "", algorithm: "SHA1", digits: "6", period: "30" });
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const secret = f.secret.replace(/[\s-]/g, "");
  // 金鑰是 base32：英文字母和 2–7 的數字，通常 16 個字以上
  const secretProblem = !secret ? null : !/^[A-Za-z2-7]+=*$/.test(secret) ? t.secretChars : secret.length < 16 ? t.secretShort : null;
  return (
    <div className="space-y-3">
      <Field label={t.fIssuer}><Input value={f.issuer} onChange={(e) => set("issuer")(e.target.value)} placeholder={t.fIssuerPh} /></Field>
      <Field label={t.fLabel}><Input value={f.label} onChange={(e) => set("label")(e.target.value)} placeholder={t.fLabelPh} /></Field>
      <Field label={t.fSecret}>
        <Input value={f.secret} onChange={(e) => set("secret")(e.target.value)} className="font-mono" autoComplete="off" spellCheck={false} placeholder="JBSW Y3DP EHPK 3PXP" />
      </Field>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{t.advanced}</summary>
        <div className="mt-3 grid grid-cols-3 gap-2">
          <Sel label={t.algorithm} value={f.algorithm} onChange={set("algorithm")} options={["SHA1", "SHA256", "SHA512"]} />
          <Sel label={t.digits} value={f.digits} onChange={set("digits")} options={["6", "7", "8"]} />
          <Sel label={t.period} value={f.period} onChange={set("period")} options={["30", "60"]} />
        </div>
      </details>
      {secretProblem && <p className="text-sm text-warning">{secretProblem}</p>}
      <Button className="w-full" disabled={!f.issuer.trim() || f.secret.replace(/\s/g, "").length < 16 || !!secretProblem || busy}
        onClick={() => onSubmit({ ...f, digits: Number(f.digits), period: Number(f.period) })}>
        {busy && <Loader2 className="animate-spin" />} {t.add}
      </Button>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block space-y-1.5"><span className="text-sm leading-none font-medium">{label}</span>{children}</label>;
}

function Sel({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: string[] }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-full" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>{options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
