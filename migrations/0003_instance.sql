-- 執行個體層級的設定（網址、推播金鑰、首次設定時間）與使用者語言
CREATE TABLE instance (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
ALTER TABLE users ADD COLUMN locale TEXT;
