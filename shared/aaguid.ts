// 常見 Passkey 提供者的 AAGUID（出處：github.com/passkeydeveloper/passkey-authenticator-aaguids）
// 同一台 iPhone 上，Apple 密碼和 Bitwarden 的 User-Agent 一樣，只有 AAGUID 分得出來
const PROVIDERS: Record<string, string> = {
  "fbfc3007-154e-4ecc-8c0b-6e020557d7bd": "Apple Passwords",
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": "Apple Passwords",
  "d548826e-79b4-db40-a3d8-11116f7e8349": "Bitwarden",
  "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4": "Google Password Manager",
  "adce0002-35bc-c60a-648b-0b25f1f05503": "Chrome",
  "771b48fd-d3d4-4f74-9232-fc157ab0507a": "Edge",
  "bada5566-a7aa-401f-bd96-45619a55120d": "1Password",
  "08987058-cadc-4b81-b6e1-30de50dcbe96": "Windows Hello",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9": "Windows Hello",
  "6028b017-b1d4-4c02-b4b3-afcdafc96bb2": "Windows Hello",
  "53414d53-554e-4700-0000-000000000000": "Samsung Pass",
  "531126d6-e717-415c-9320-3d9aa6981239": "Dashlane",
  "50726f74-6f6e-5061-7373-50726f746f6e": "Proton Pass",
  "b84e4048-15dc-4dd0-8640-f4f60813c8af": "NordPass",
  "f3809540-7f14-49c1-a8b3-8f813b225541": "Enpass",
  "b78a0a55-6ef8-d246-a042-ba0f6d55050c": "LastPass",
  "fdb141b2-5d84-443e-8a35-4698c205a502": "KeePassXC",
  "eaecdef2-1c31-5634-8639-f1cbd9c00a08": "KeePassDX",
};

export function passkeyProvider(aaguid: string | undefined): string | null {
  return (aaguid && PROVIDERS[aaguid.toLowerCase()]) || null;
}

/** 新 Passkey 的預設名稱：認得提供者就寫「Bitwarden · iPhone」，否則只用裝置名 */
export function passkeyName(device: unknown, aaguid: string | undefined): string {
  const base = String(device || "").trim().slice(0, 40) || "Passkey";
  const provider = passkeyProvider(aaguid);
  return (provider ? `${provider} · ${base}` : base).slice(0, 40);
}
