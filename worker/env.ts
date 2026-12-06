import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  ASSETS: Fetcher;
  IP_RL?: RateLimit;
  CODE_RL?: RateLimit;
  ORIGIN: string;
  RP_ID: string;
  RP_NAME: string;
  /** 由 withConfig 設定：網址來自設定（環境變數或首次設定），不是猜這次請求的網址 */
  ORIGIN_PINNED?: boolean;
  /** 舊部署用的金鑰 JSON：{"1":"<32 bytes base64>", ...}；新部署改用 AGENTOTP_SECRET */
  ENC_KEYS?: string;
  ENC_KEY_CURRENT?: string;
  /** 根金鑰（32 bytes 以上，base64 或 hex），其他金鑰都由它推導 */
  AGENTOTP_SECRET?: string;
  /** 換根金鑰期間，舊的根金鑰放這裡，舊資料才解得開 */
  AGENTOTP_SECRET_PREVIOUS?: string;
  /** 改名前的名稱，仍然有效（同時有新名稱時只用來解舊資料） */
  AUTHBOX_SECRET?: string;
  AUTHBOX_SECRET_PREVIOUS?: string;
  /** 設成 "0" 會關掉 /recover 緊急復原 */
  BREAK_GLASS?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** 動態註冊（DCR）全站每天最多幾個新連接器，預設 100；"0" 會關掉動態註冊 */
  DCR_DAILY_LIMIT?: string;
  /** 只在本機測試設定，會開放 /test/* */
  TEST_MODE?: string;
  OAUTH_PROVIDER: OAuthHelpers;
}

export interface User {
  id: string;
  display_name: string;
  role: "admin" | "user";
  locale?: string | null;
}

export interface Connection {
  id: string;
  user_id: string;
  kind: "oauth" | "token";
  name: string;
  scope_all: number;
  always_ask: number;
  revoked_at: number | null;
  expires_at: number | null;
  last_used_at: number | null;
}

export interface AccountRow {
  id: string;
  owner_id: string;
  issuer: string;
  label: string;
  secret_ct: string;
  iv: string;
  key_version: string;
  algorithm: "SHA1" | "SHA256" | "SHA512";
  digits: number;
  period: number;
  require_approval: number;
  notify_access: number;
  created_at: number;
  updated_at: number;
}
