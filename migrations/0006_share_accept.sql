-- 分享要對方接受後才生效。既有的分享視為已接受
ALTER TABLE shares ADD COLUMN accepted_at INTEGER;
UPDATE shares SET accepted_at = created_at;
