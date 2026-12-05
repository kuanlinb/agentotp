-- 稽核紀錄加上國家、城市、網路業者，方便事後追查
ALTER TABLE audit_log ADD COLUMN country TEXT;
ALTER TABLE audit_log ADD COLUMN city TEXT;
ALTER TABLE audit_log ADD COLUMN network TEXT;
CREATE INDEX audit_account ON audit_log(account_id, ts);
