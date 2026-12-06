import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Activity, Bot, KeyRound, Loader2, Settings as SettingsIcon } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { api } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { cn } from "@/lib/utils";
import { APP_NAME } from "@shared/brand";
import { refreshPushSubscription } from "@/lib/push";
import { LoginPage } from "@/pages/Login";
import { InvitePage } from "@/pages/Invite";
import { VaultPage } from "@/pages/Vault";
import { AgentsPage } from "@/pages/Agents";
import { ActivityPage } from "@/pages/Activity";
import { SettingsPage } from "@/pages/Settings";
import { ApprovePage } from "@/pages/Approve";
import { ConnectPage } from "@/pages/Connect";
import { RootKeyPage } from "@/pages/RootKey";
import { PendingApprovals } from "@/components/PendingApprovals";
import { useLocale, useT } from "@/i18n";
import { appMsgs } from "@/i18n/app";

export interface Me {
  id: string;
  display_name: string;
  role: "admin" | "user";
  locale?: string | null;
}

const MeCtx = createContext<{ me: Me | null; refresh: () => Promise<void> }>({ me: null, refresh: async () => {} });
export const useMe = () => useContext(MeCtx);

const TABS = [
  { to: "/", key: "vault", icon: KeyRound },
  { to: "/agents", key: "agents", icon: Bot },
  { to: "/activity", key: "activity", icon: Activity },
  { to: "/settings", key: "settings", icon: SettingsIcon },
];

export function App() {
  const { path, navigate } = useRouter();
  const t = useT(appMsgs);
  const { locale } = useLocale();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [needsSetup, setNeedsSetup] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await api<{ user: Me | null }>("GET", "/auth/me");
      setMe(r.user);
    } catch {
      // 網路錯誤或太頻繁：保留原本的狀態，不要當成被登出（第一次載入才顯示登入頁）
      setMe((prev) => (prev === undefined ? null : prev));
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  // 還沒有管理員的新部署：登入頁改成首次設定
  useEffect(() => {
    if (me !== null) return;
    api<{ needs_setup: boolean; root_secret: boolean }>("GET", "/auth/setup/status")
      .then((s) => setNeedsSetup(s.needs_setup && s.root_secret)).catch(() => {});
  }, [me]);
  useEffect(() => { if (me) refreshPushSubscription().catch(() => {}); }, [me]);
  // 讓伺服器知道要用哪種語言送推播
  useEffect(() => {
    if (me && (me.locale ?? null) !== locale) api("PATCH", "/app-api/me", { locale }).catch(() => {});
  }, [me, locale]);

  // 點推播通知時，service worker 會要求跳到指定頁
  useEffect(() => {
    const onMsg = (e: MessageEvent) => { if (e.data?.type === "navigate") navigate(e.data.url); };
    navigator.serviceWorker?.addEventListener("message", onMsg);
    return () => navigator.serviceWorker?.removeEventListener("message", onMsg);
  }, [navigate]);

  if (path === "/setup" || path === "/recover") {
    return <Shell><RootKeyPage mode={path === "/setup" ? "setup" : "recover"} /><Toaster position="top-center" /></Shell>;
  }
  if (path === "/invite") return <Shell><InvitePage onDone={refresh} /><Toaster position="top-center" /></Shell>;

  if (me === undefined) {
    return <div className="flex min-h-dvh items-center justify-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>;
  }
  if (!me && needsSetup) return <Shell><RootKeyPage mode="setup" /><Toaster position="top-center" /></Shell>;
  if (!me) return <Shell><LoginPage onDone={refresh} /><Toaster position="top-center" /></Shell>;

  let page;
  if (path.startsWith("/approve/")) page = <ApprovePage id={path.split("/")[2]} />;
  else if (path.startsWith("/connect/")) page = <ConnectPage rid={path.split("/")[2]} />;
  else if (path === "/agents") page = <AgentsPage />;
  else if (path === "/activity") page = <ActivityPage />;
  else if (path === "/settings") page = <SettingsPage />;
  else page = <VaultPage />;

  const showTabs = !path.startsWith("/connect/") && !path.startsWith("/approve/");

  return (
    <MeCtx.Provider value={{ me, refresh }}>
      <Shell>
        <main className={cn("mx-auto w-full max-w-2xl px-4 pt-[max(env(safe-area-inset-top),1rem)] lg:max-w-5xl lg:px-10 lg:pt-10",
          showTabs ? "pb-28 lg:pb-12 lg:pl-[17rem]" : "pb-10")}>{showTabs && <PendingApprovals />}{page}</main>
        {showTabs && (
          <nav className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/85 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:inset-y-0 lg:left-0 lg:right-auto lg:w-60 lg:border-r lg:border-t-0 lg:bg-card lg:pb-0 lg:backdrop-blur-none">
            <div className="hidden items-center gap-3 px-6 pb-6 pt-8 lg:flex">
              <img src="/icon-192.png" alt="" className="size-9 rounded-[24%]" />
              <span className="font-display text-xl font-bold">{APP_NAME}</span>
            </div>
            <div className="mx-auto grid max-w-2xl grid-cols-4 lg:mx-0 lg:flex lg:flex-col lg:gap-1 lg:px-3">
              {TABS.map((tab) => {
                const active = tab.to === "/" ? path === "/" : path.startsWith(tab.to);
                return (
                  <button
                    key={tab.to}
                    onClick={() => navigate(tab.to)}
                    className={cn("flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium transition-colors lg:flex-row lg:gap-3 lg:rounded-xl lg:px-3 lg:py-2 lg:text-sm",
                      active && "lg:bg-accent",
                      active ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
                    aria-current={active ? "page" : undefined}
                  >
                    <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors lg:w-auto", active && "bg-brass-soft text-brass lg:bg-transparent")}>
                      <tab.icon className="size-[20px]" strokeWidth={active ? 2.3 : 1.8} />
                    </span>
                    {t[tab.key as "vault" | "agents" | "activity" | "settings"]}
                  </button>
                );
              })}
            </div>
          </nav>
        )}
        <Toaster position="top-center" />
      </Shell>
    </MeCtx.Provider>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-background">{children}</div>;
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: React.ReactNode }) {
  return (
    <header className="mb-5 flex items-end justify-between gap-3 pt-2">
      <div className="min-w-0">
        <h1 className="text-[32px] font-bold leading-tight tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {action}
    </header>
  );
}
