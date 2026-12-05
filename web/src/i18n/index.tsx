// 介面語言：每個頁面一個字典檔（web/src/i18n/*.ts），用 defineMessages 定義英文和繁中兩份。
// 語言偵測順序：使用者選過的（localStorage）→ 瀏覽器語言 → 英文。
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "en" | "zh-Hant";
export const LOCALES: { id: Locale; label: string }[] = [
  { id: "en", label: "English" },
  { id: "zh-Hant", label: "繁體中文" },
];

/** BCP 47 標籤，給 Intl 和 <html lang> 用 */
export const intlLocale = (l: Locale) => (l === "zh-Hant" ? "zh-TW" : "en");

const STORAGE_KEY = "abx_locale";

export function detectLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "zh-Hant") return saved;
  } catch {}
  for (const l of navigator.languages ?? [navigator.language]) {
    if (/^zh\b/i.test(l)) return "zh-Hant";
    if (/^en\b/i.test(l)) return "en";
  }
  return "en";
}

/** 英文是基準，繁中必須有一樣的結構（少一個 key 會編譯失敗） */
export function defineMessages<T>(m: { en: T; "zh-Hant": NoInfer<T> }) {
  return m;
}
export type Messages<T> = { en: T; "zh-Hant": T };

// 給 React 以外的程式（toast、錯誤訊息、格式化）用
let current: Locale = detectLocale();
export const getLocale = () => current;
export const tr = <T,>(m: Messages<T>): T => m[current];

const Ctx = createContext<{ locale: Locale; setLocale: (l: Locale) => void }>({ locale: current, setLocale: () => {} });

function apply(l: Locale) {
  current = l;
  document.documentElement.lang = l === "zh-Hant" ? "zh-Hant-TW" : "en";
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setState] = useState<Locale>(current);
  useEffect(() => apply(locale), [locale]);
  const setLocale = (l: Locale) => {
    try { localStorage.setItem(STORAGE_KEY, l); } catch {}
    apply(l);
    setState(l);
  };
  return <Ctx.Provider value={{ locale, setLocale }}>{children}</Ctx.Provider>;
}

export const useLocale = () => useContext(Ctx);

/** 取得目前語言的字典；換語言時元件會重畫 */
export function useT<T>(m: Messages<T>): T {
  return m[useContext(Ctx).locale];
}

apply(current);
