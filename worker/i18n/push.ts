// 推播通知文字：依收件人的語言（users.locale），沒設定就用英文
export type Locale = "en" | "zh-Hant";

export const toLocale = (v: string | null | undefined): Locale => (v === "zh-Hant" ? "zh-Hant" : "en");

type Text = { title: string; body: string };

const en = {
  secretExported: (issuer: string): Text => ({ title: "Security notice", body: `The secret for "${issuer}" was just exported. If it wasn't you, check Activity now.` }),
  allExported: (n: number): Text => ({ title: "Security notice", body: `All your accounts (${n}) were just exported for a backup. If it wasn't you, check Activity now.` }),
  shared: (who: string, issuer: string): Text => ({ title: "Share invitation", body: `${who} wants to share "${issuer}" with you. Open AgentOTP to accept or decline.` }),
  pushTest: (app: string): Text => ({ title: app, body: "Notifications are working 🎉" }),
  recoveryPasskey: (): Text => ({ title: "Security notice", body: "Someone used a recovery link to add a new passkey to your account. If it wasn't you, tell your admin right away." }),
  deviceLinkPasskey: (): Text => ({ title: "New device added", body: "A new passkey was added to your account with an add-device link. If it wasn't you, remove it in Settings and sign out other devices." }),
  recoveryInvite: (): Text => ({ title: "Security notice", body: "An admin created a recovery link for your account. If you didn't ask for one, tell your admin right away." }),
  breakGlass: (): Text => ({ title: "Security notice", body: "Someone used the root secret to create an admin recovery link. If it wasn't you, rotate the root secret now." }),
  approval: (who: string, conn: string, account: string): Text => ({
    title: `AI wants the code for "${account}"`,
    body: `${who}'s AI (${conn}) is waiting for you. Tap within 5 minutes to allow or deny.`,
  }),
  accessed: (who: string, conn: string, account: string): Text => ({
    title: "AI used a code",
    body: `${who}'s AI (${conn}) just got the code for "${account}". Not expected? Revoke it in AI connections.`,
  }),
  someone: "Someone",
};

const zh: typeof en = {
  secretExported: (issuer) => ({ title: "安全通知", body: `「${issuer}」的金鑰剛被匯出。不是你做的，請馬上查看「紀錄」。` }),
  allExported: (n) => ({ title: "安全通知", body: `你的全部帳號（${n} 個）剛被匯出備份。不是你做的，請馬上查看「紀錄」。` }),
  shared: (who, issuer) => ({ title: "分享邀請", body: `${who} 想分享「${issuer}」給你，打開 AgentOTP 接受或拒絕。` }),
  pushTest: (app) => ({ title: app, body: "通知設定成功 🎉" }),
  recoveryPasskey: () => ({ title: "安全通知", body: "有人用復原登入連結為你加了新的 Passkey。不是你的話，請立刻告訴管理員。" }),
  deviceLinkPasskey: () => ({ title: "加了新裝置", body: "有人用加裝置連結為你的帳號加了新的 Passkey。不是你的話，請到設定移除它，並登出其他裝置。" }),
  recoveryInvite: () => ({ title: "安全通知", body: "管理員為你的帳號建立了復原登入連結。不是你要求的話，請立刻告訴管理員。" }),
  breakGlass: () => ({ title: "安全通知", body: "有人用根金鑰產生了管理員緊急復原連結。不是你的話，請立刻換根金鑰。" }),
  approval: (who, conn, account) => ({ title: `AI 想拿「${account}」的驗證碼`, body: `${who} 的 AI（${conn}）在等你允許，請在 5 分鐘內點開處理。` }),
  accessed: (who, conn, account) => ({ title: "AI 取用了驗證碼", body: `${who} 的 AI（${conn}）剛拿了「${account}」的驗證碼。不是你預期的？到「AI 連線」撤銷它。` }),
  someone: "有人",
};

export const pushText = (l: Locale) => (l === "zh-Hant" ? zh : en);
