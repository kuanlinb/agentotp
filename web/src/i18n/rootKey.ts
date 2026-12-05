import { defineMessages } from ".";

export const rootKeyMsgs = defineMessages({
  en: {
    setupTitle: (app: string) => `Set up ${app}`,
    recoverTitle: "Recover admin access with the root secret",
    setupDesc: "Paste the root secret (AGENTOTP_SECRET) you set when deploying, to prove you own this deployment. Then you'll create the first admin account.",
    recoverDesc: "Use this only if every admin passkey is lost. On success, all admins are notified and old passkeys stop working.",
    localOnly: "The root secret is calculated on this device only and never sent to the server.",
    label: "Root secret",
    setupBtn: "Continue",
    recoverBtn: "Create recovery link",
    back: "Back to sign in",
    root_secret_format: "That root secret format is wrong (use base64 or hex)",
    root_secret_short: "That root secret is too short (at least 32 bytes)",
  },
  "zh-Hant": {
    setupTitle: (app: string) => `設定你的 ${app}`,
    recoverTitle: "用根金鑰找回管理員",
    setupDesc: "貼上部署時設定的根金鑰（AGENTOTP_SECRET），證明你是部署的人。接著會建立第一個管理員帳號。",
    recoverDesc: "管理員的 Passkey 全部遺失時才用這個。成功後所有管理員都會收到通知，舊的 Passkey 會失效。",
    localOnly: "根金鑰只在這台裝置上計算，不會送到伺服器。",
    label: "根金鑰",
    setupBtn: "繼續",
    recoverBtn: "產生復原連結",
    back: "回到登入",
    root_secret_format: "根金鑰格式不對（要 base64 或 hex）",
    root_secret_short: "根金鑰太短（至少 32 bytes）",
  },
});
