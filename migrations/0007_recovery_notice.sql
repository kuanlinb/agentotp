-- 用復原連結登入後，要提醒一次：AI 連線沒有跟著撤銷（NULL = 不用提醒）
ALTER TABLE users ADD COLUMN recovery_notice_at INTEGER;
