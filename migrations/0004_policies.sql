-- 審核規則：限時授權、AI 附上的理由、取碼通知、連線一律要審核
ALTER TABLE approvals ADD COLUMN reason TEXT;
ALTER TABLE accounts ADD COLUMN notify_access INTEGER NOT NULL DEFAULT 0;
ALTER TABLE connections ADD COLUMN always_ask INTEGER NOT NULL DEFAULT 0;

-- 核准時選「1 小時內不用再問」之類：這段時間內同一個連線取同一個帳號不用再審核
CREATE TABLE approval_grants (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX approval_grants_lookup ON approval_grants(connection_id, account_id, expires_at);
CREATE INDEX approval_grants_owner ON approval_grants(owner_id, expires_at);
