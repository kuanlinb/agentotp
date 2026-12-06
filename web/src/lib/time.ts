import { getLocale, intlLocale } from "@/i18n";

/** 秒數時間戳 → 相對時間（例如 3 分鐘前），依目前語言 */
export function relTime(ts: number): string {
  const diff = ts - Date.now() / 1000;
  const abs = Math.abs(diff);
  const fmt = new Intl.RelativeTimeFormat(intlLocale(getLocale()), { numeric: "auto" });
  if (abs < 60) return fmt.format(Math.round(diff), "second");
  if (abs < 3600) return fmt.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return fmt.format(Math.round(diff / 3600), "hour");
  if (abs < 86400 * 30) return fmt.format(Math.round(diff / 86400), "day");
  return new Date(ts * 1000).toLocaleDateString(intlLocale(getLocale()));
}

export function dateTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString(intlLocale(getLocale()), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
