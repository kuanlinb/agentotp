import { defineMessages } from ".";

export const browserMsgs = defineMessages({
  en: {
    wechat: "WeChat",
    faceId: "Sign in with Face ID",
    touchId: "Sign in with a passkey",
    touchIdHint: "Use Touch ID. No Touch ID on this Mac? Choose \"Use a phone\" and scan the QR code on screen with your iPhone.",
    windows: "Sign in with a passkey",
    windowsHint: "Use Windows Hello or your phone. No fingerprint or face recognition on this computer? When the window appears, choose \"Use a phone or tablet\", scan the QR code with your phone's camera, then confirm on the phone.",
    android: "Sign in with fingerprint or screen lock",
    other: "Sign in with a passkey",
    otherHint: "You can choose \"Use a phone\" and scan the QR code with your iPhone to sign in.",
  },
  "zh-Hant": {
    wechat: "微信",
    faceId: "用 Face ID 登入",
    touchId: "用 Touch ID 或手機登入",
    touchIdHint: "Mac 沒有 Touch ID 的話，選「使用手機」，用 iPhone 掃畫面上的 QR code。",
    windows: "用 Windows Hello 或手機登入",
    windowsHint: "電腦沒有指紋或臉部辨識也沒關係：跳出視窗時選「使用手機或平板」，用 iPhone 相機掃 QR code，再用 Face ID 確認。",
    android: "用指紋或螢幕鎖登入",
    other: "用 Passkey 登入",
    otherHint: "可以選「使用手機」，用 iPhone 掃 QR code 登入。",
  },
});
