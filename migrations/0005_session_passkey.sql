-- 記住每個工作階段是用哪把 Passkey 登入的：移除 Passkey 時一併登出那些裝置
ALTER TABLE sessions ADD COLUMN cred_id TEXT;
CREATE INDEX sessions_cred ON sessions(cred_id);
