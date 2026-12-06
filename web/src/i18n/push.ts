import { defineMessages } from ".";

export const pushMsgs = defineMessages({
  en: {
    iosNeedsHome: "First use Safari's \"Add to Home Screen\", then open the app from your Home Screen to turn on notifications",
    unsupported: "This browser doesn't support push notifications",
    denied: "Notification permission was denied. You can turn it on in system settings",
    notConfigured: "Push isn't set up on the server yet",
  },
  "zh-Hant": {
    iosNeedsHome: "請先用 Safari「加入主畫面」，再從主畫面打開 App 開啟通知",
    unsupported: "這個瀏覽器不支援通知",
    denied: "通知權限被拒絕，可以到系統設定裡打開",
    notConfigured: "網站還沒設定好通知，請告訴管理員",
  },
});
