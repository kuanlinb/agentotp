import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Activity, Bot, KeyRound, Loader2, Settings as SettingsIcon } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { api, ApiError } from "@/lib/api";
import { useRouter } from "@/lib/router";
import { cn } from "@/lib/utils";
import { APP_NAME } from "@shared/brand";
import { refreshPushSubscription } from "@/lib/push";
import { Brand, LoginPage } from "@/pages/Login";
import { AddDevicePage, InvitePage } from "@/pages/Invite";
import { VaultPage } from "@/pages/Vault";
import { AgentsPage } from "@/pages/Agents";
import { ActivityPage } from "@/pages/Activity";
import { SettingsPage } from "@/pages/Settings";
import { ApprovePage } from "@/pages/Approve";
import { ConnectPage } from "@/pages/Connect";
import { RootKeyPage, RootSecretProblemPage, type SetupStatus } from "@/pages/RootKey";
import { PendingApprovals } from "@/components/PendingApprovals";
import { RecoveryNotice } from "@/components/RecoveryNotice";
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
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [recovered, setRecovered] = useState<{ connections: number } | null>(null);
  const [offline, setOffline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await api<{ user: Me | null; recovery_notice?: { connections: number } | null }>("GET", "/auth/me");
      setMe(r.user);
      setRecovered(r.recovery_notice ?? null);
    } catch (e) {
      // 還沒連上網路：不知道有沒有登入，先不顯示登入頁，等一下再試
      if (e instanceof ApiError && e.code === "network") { setOffline(true); setTimeout(refresh, 3000); return; }
      // 網路錯誤或太頻繁：保留原本的狀態，不要當成被登出（第一次載入才顯示登入頁）
      // 根金鑰沒設定（503）或不能用（500）時也會到這裡，下面的設定狀態會說明怎麼修
      setMe((prev) => (prev === undefined ? null : prev));
    }
  }, []);

  const [statusTried, setStatusTried] = useState(false);
  const loadStatus = useCallback(async () => {
    const s = await api<SetupStatus>("GET", "/auth/setup/status").catch(() => null);
    if (s) setStatus(s);
    setStatusTried(true);
    return s;
  }, []);
  const recheckSecret = useCallback(async () => {
    const s = await loadStatus();
    if (s?.root_secret_state === "ok") await refresh();
    return s;
  }, [loadStatus, refresh]);

  useEffect(() => { refresh(); }, [refresh]);
  // 登入狀態在開著的時候結束（從別的裝置登出、過期）：換成登入頁
  useEffect(() => {
    const out = () => setMe(null);
    addEventListener("signed-out", out);
    return () => removeEventListener("signed-out", out);
  }, []);
  // 沒登入時看網站的設定狀態：還沒有管理員就改成首次設定，根金鑰有問題就說明怎麼修
  useEffect(() => { if (me === null) loadStatus(); }, [me, loadStatus]);
  const secretBroken = status?.root_secret_state === "missing" || status?.root_secret_state === "invalid";
  const needsSetup = !!status && status.needs_setup && status.root_secret;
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

  if ((path === "/setup" || path === "/recover") && !secretBroken) {
    return <Shell><RootKeyPage mode={path === "/setup" ? "setup" : "recover"} /><AppToaster /></Shell>;
  }
  if (path === "/invite") return <Shell><InvitePage onDone={refresh} /><AppToaster /></Shell>;
  if (path === "/add-device") return <Shell><AddDevicePage onDone={refresh} /><AppToaster /></Shell>;

  if (me === undefined || (me === null && !statusTried)) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        <Loader2 className="size-6 animate-spin" />{offline && t.offline}
      </div>
    );
  }
  if (!me && status && secretBroken) return <Shell><RootSecretProblemPage status={status} onRecheck={recheckSecret} /><AppToaster /></Shell>;
  if (!me && needsSetup) return <Shell><RootKeyPage mode="setup" /><AppToaster /></Shell>;
  if (!me) return <Shell><LoginPage onDone={refresh} recoverEnabled={!!status?.recover_enabled} /><AppToaster /></Shell>;

  let page;
  // key：點另一則通知就換成全新的一頁，不能留著上一個要求的內容和選好的時間
  if (path.startsWith("/approve/")) page = <ApprovePage key={path} id={path.split("/")[2]} />;
  else if (path.startsWith("/connect/")) page = <ConnectPage rid={path.split("/")[2]} />;
  else if (path === "/agents") page = <AgentsPage key={recovered ? "recovered" : "normal"} />;
  else if (path === "/activity") page = <ActivityPage />;
  else if (path === "/settings") page = <SettingsPage />;
  else page = <VaultPage />;

  const showTabs = !path.startsWith("/connect/") && !path.startsWith("/approve/");

  return (
    <MeCtx.Provider value={{ me, refresh }}>
      <Shell>
        <main className={cn("mx-auto w-full max-w-2xl px-4 pt-[max(env(safe-area-inset-top),1rem)] lg:max-w-5xl lg:px-10 lg:pt-10",
          showTabs ? "pb-28 lg:pb-12 lg:pl-[17rem]" : "pb-10")}>{showTabs && recovered && <RecoveryNotice connections={recovered.connections} onDone={refresh} />}{showTabs && <PendingApprovals />}{page}</main>
        {showTabs && (
          <nav className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/85 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:inset-y-0 lg:left-0 lg:right-auto lg:w-60 lg:border-r lg:border-t-0 lg:bg-card lg:pb-0 lg:backdrop-blur-none">
            <div className="hidden items-center gap-3 px-6 pb-6 pt-8 lg:flex">
              <Brand size={36} />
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
        <AppToaster />
      </Shell>
    </MeCtx.Provider>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="min-h-dvh bg-background">{children}</div>;
}

/** 電腦：右下角，不蓋住頁面標題；手機：上方中間，在瀏海和狀態列下面。一律淺色 */
function AppToaster() {
  const [wide, setWide] = useState(() => typeof matchMedia === "function" && matchMedia("(min-width: 1024px)").matches);
  useEffect(() => {
    const mq = matchMedia("(min-width: 1024px)");
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return (
    <Toaster theme="light" position={wide ? "bottom-right" : "top-center"}
      offset={wide ? 24 : undefined} mobileOffset={{ top: "max(env(safe-area-inset-top), 12px)" }} />
  );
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
