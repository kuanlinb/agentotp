// 同意頁上不顯示警告的回呼網域（常見的 AI 用戶端）；其他網域會提醒使用者確認
export const KNOWN_CLIENT_HOSTS = ["claude.ai", "claude.com", "chatgpt.com", "openai.com"];

export function isKnownClientHost(host: string): boolean {
  const h = host.toLowerCase();
  return KNOWN_CLIENT_HOSTS.some((k) => h === k || h.endsWith(`.${k}`));
}
