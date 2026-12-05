-- authbox schema v1
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
  created_at INTEGER NOT NULL,
  disabled_at INTEGER
);

CREATE TABLE passkeys (
  cred_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  public_key TEXT NOT NULL,          -- base64url
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,                   -- JSON array
  device_type TEXT,
  backed_up INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_user ON passkeys(user_id);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('join', 'recovery')),
  role TEXT NOT NULL DEFAULT 'user',
  target_user_id TEXT REFERENCES users(id),
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  reauth_at INTEGER,
  ip TEXT,
  ua TEXT,
  revoked_at INTEGER
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  user_id TEXT,
  challenge TEXT NOT NULL,
  data TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  issuer TEXT NOT NULL,
  label TEXT NOT NULL,
  secret_ct TEXT NOT NULL,           -- base64 AES-GCM ciphertext
  iv TEXT NOT NULL,
  key_version TEXT NOT NULL,
  algorithm TEXT NOT NULL,
  digits INTEGER NOT NULL,
  period INTEGER NOT NULL,
  require_approval INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX accounts_owner ON accounts(owner_id);

CREATE TABLE shares (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  grantee_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, grantee_id)
);
CREATE INDEX shares_grantee ON shares(grantee_id);

-- 給 agent 的連線：OAuth（Claude 連接器）或 API token
CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('oauth', 'token')),
  name TEXT NOT NULL,
  token_hash TEXT,                   -- token 類型才有
  oauth_client_id TEXT,
  oauth_grant_user TEXT,
  scope_all INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  last_ip TEXT,
  expires_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX connections_user ON connections(user_id);

CREATE TABLE connection_accounts (
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (connection_id, account_id)
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'consumed', 'expired')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  expires_at INTEGER NOT NULL,
  ip TEXT,
  ua TEXT
);
CREATE INDEX approvals_lookup ON approvals(connection_id, account_id, status);
CREATE INDEX approvals_owner ON approvals(owner_id, status);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor_user_id TEXT,
  owner_user_id TEXT,
  actor_type TEXT NOT NULL,          -- user / connection / system
  connection_id TEXT,
  account_id TEXT,
  event TEXT NOT NULL,
  outcome TEXT NOT NULL,             -- ok / denied / pending / error
  ip TEXT,
  ua TEXT,
  detail TEXT
);
CREATE INDEX audit_actor ON audit_log(actor_user_id, ts);
CREATE INDEX audit_owner ON audit_log(owner_user_id, ts);

CREATE TABLE push_subs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  ua TEXT,
  created_at INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE counters (
  key TEXT NOT NULL,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, window)
);
