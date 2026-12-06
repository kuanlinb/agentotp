import { defineMessages } from ".";

export const installHintMsgs = defineMessages({
  en: {
    close: "Close",
    title: (app: string) => `Add ${app} to your Home Screen`,
    desc: "Open it like any app, and get notified when an AI asks for a code.",
    step1a: "1. Tap",
    step1b: "Share in Safari (on iOS 26, tap ⋯ first)",
    step2a: "2. Choose",
    step2b: "Add to Home Screen",
  },
  "zh-Hant": {
    close: "關閉",
    title: (app: string) => `把 ${app} 加到主畫面`,
    desc: "像一般 App 一樣打開，也才收得到「AI 要碼」的通知。",
    step1a: "1. 點 Safari 的",
    step1b: "分享（iOS 26 要先點「⋯」）",
    step2a: "2. 選",
    step2b: "加入主畫面",
  },
});
