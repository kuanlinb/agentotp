import { defineMessages } from ".";

export const appMsgs = defineMessages({
  en: {
    vault: "Vault", agents: "AI connections", activity: "Activity", settings: "Settings",
    recoveredTitle: (n: number) => (n === 1 ? "1 AI connection from before the recovery still works" : `${n} AI connections from before the recovery still work`),
    recoveredDesc: "The recovery link signed out your old devices, but it did not touch your AI connections and API tokens. If someone else may have your old device, revoke them all and connect again.",
    revokeAll: "Revoke all AI connections",
    revokeAllConfirm: "Revoke all your AI connections, including any you made after the recovery? Every AI and script loses access right away and has to be connected again.",
    revokedAll: "All AI connections revoked",
    reviewConnections: "Look at them first",
    keepAll: "Keep them",
    offline: "Waiting for a network connection…",
  },
  "zh-Hant": {
    vault: "保險箱", agents: "AI 連線", activity: "紀錄", settings: "設定",
    recoveredTitle: (n: number) => `復原前的 ${n} 個 AI 連線還能用`,
    recoveredDesc: "復原連結已經登出你的舊裝置，但沒有動到 AI 連線和 API token。如果舊裝置可能在別人手上，請全部撤銷，再重新連接。",
    revokeAll: "撤銷所有 AI 連線",
    revokeAllConfirm: "要撤銷所有 AI 連線嗎？復原之後才新增的也包括在內。所有 AI 和腳本會立刻失去存取權，之後要重新連接。",
    revokedAll: "已撤銷所有 AI 連線",
    reviewConnections: "先看有哪些",
    keepAll: "保留",
    offline: "等待網路連線…",
  },
});
