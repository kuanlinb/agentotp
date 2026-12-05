/** CSV 欄位：必要時加引號；以 = + - @ tab CR 開頭的值前面加 '，防止試算表把它當公式 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
