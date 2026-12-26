// 選「這個 AI 可以用哪些帳號」，並在同一處決定每個帳號要不要「先問我」。
// 用在 OAuth 同意頁和建立／調整 API token 的視窗。
import { Lock } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { useT } from "@/i18n";
import { agentsMsgs } from "@/i18n/agents";

export interface PickableAccount {
  id: string;
  issuer: string;
  label: string;
  owner_name: string;
  mine: boolean;
  /** 「先問我」目前的狀態；伺服器沒給就不顯示開關（不猜） */
  require_approval?: boolean;
}

export type AskMap = Record<string, boolean>;

/** 開啟時的「先問我」狀態，用來比對使用者改了哪些 */
export const initialAsk = (accounts: PickableAccount[]): AskMap =>
  Object.fromEntries(accounts.filter((a) => a.mine && a.require_approval !== undefined).map((a) => [a.id, !!a.require_approval]));

/**
 * 把使用者改過的「先問我」存回帳號。要在建立連線之前呼叫：開啟的保護先生效，AI 才拿到存取權。
 * 關掉「先問我」是放寬保護，伺服器會要求重新驗證（api() 會自動跳出 Passkey）。
 */
export async function saveAsk(accounts: PickableAccount[], ask: AskMap) {
  const changed = accounts.filter((a) => a.mine && a.id in ask && ask[a.id] !== !!a.require_approval);
  // 先開再關：就算關的那一步被取消，要開的保護也已經生效
  changed.sort((x, y) => Number(ask[y.id]) - Number(ask[x.id]));
  for (const a of changed) {
    await api("PATCH", `/app-api/accounts/${a.id}`, { require_approval: ask[a.id] });
    a.require_approval = ask[a.id];
  }
  return changed.length;
}

export function AccountPicker({ accounts, all, setAll, ids, toggle, ask, setAsk, label, empty, listClassName = "max-h-56" }: {
  accounts: PickableAccount[];
  all: boolean;
  setAll: (v: boolean) => void;
  ids: Set<string>;
  toggle: (id: string) => void;
  ask: AskMap;
  setAsk: (next: AskMap) => void;
  label: string;
  empty: string;
  listClassName?: string;
}) {
  const t = useT(agentsMsgs);
  const showAsk = accounts.some((a) => a.mine && a.id in ask);
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <label className="flex items-center gap-3 rounded-xl border p-3">
        <Checkbox checked={all} onCheckedChange={(v) => setAll(!!v)} />
        <span className="text-sm">{t.allMineFuture}</span>
      </label>
      <div className={`${listClassName} overflow-y-auto rounded-xl border`}>
        {showAsk && (
          <div className="flex justify-end border-b px-3 py-1.5 text-xs font-medium text-muted-foreground">
            <span className="flex items-center gap-1"><Lock className="size-3 text-warning" />{t.askFirst}</span>
          </div>
        )}
        <div className="space-y-1 p-2">
          {accounts.length === 0 && <p className="p-2 text-sm text-muted-foreground">{empty}</p>}
          {accounts.map((a) => {
            const covered = all && a.mine;
            return (
              <div key={a.id} className="flex min-h-11 items-center gap-3 rounded-lg px-2 py-1 hover:bg-accent/50">
                <label className="flex min-w-0 flex-1 items-center gap-3 py-1">
                  <Checkbox checked={covered || ids.has(a.id)} disabled={covered} onCheckedChange={() => toggle(a.id)} />
                  <span className="min-w-0 text-sm">
                    <span className="font-medium">{a.issuer}</span> <span className="text-muted-foreground">{a.label}</span>
                    {!a.mine && <span className="text-muted-foreground">{t.sharedBy(a.owner_name)}</span>}
                  </span>
                </label>
                {a.mine && a.id in ask ? (
                  <Switch checked={ask[a.id]} aria-label={`${t.askFirst}: ${a.issuer}${a.label ? ` ${a.label}` : ""}`}
                    onCheckedChange={(v) => setAsk({ ...ask, [a.id]: v })} />
                ) : !a.mine && a.require_approval ? (
                  <span className="shrink-0 text-xs text-muted-foreground">{t.asksOwner(a.owner_name)}</span>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
      {showAsk && <p className="text-xs text-muted-foreground">{t.askFirstHint}</p>}
    </div>
  );
}
