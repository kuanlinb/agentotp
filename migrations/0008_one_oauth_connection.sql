-- 同一個使用者、同一個 App 只能有一個有效的 OAuth 連線。以前同時連接兩次會留下兩個：保留最新的，其他的撤銷
UPDATE connections SET revoked_at = CAST(strftime('%s', 'now') AS INTEGER)
 WHERE kind = 'oauth' AND revoked_at IS NULL AND EXISTS (
   SELECT 1 FROM connections n WHERE n.user_id = connections.user_id AND n.oauth_client_id = connections.oauth_client_id
      AND n.kind = 'oauth' AND n.revoked_at IS NULL AND (n.created_at, n.rowid) > (connections.created_at, connections.rowid));
CREATE UNIQUE INDEX connections_one_oauth ON connections(user_id, oauth_client_id) WHERE kind = 'oauth' AND revoked_at IS NULL;
