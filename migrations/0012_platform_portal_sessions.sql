CREATE TABLE platform_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_digest TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX platform_sessions_expiry ON platform_sessions(expires_at);

CREATE TABLE platform_totp_counters (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_digest TEXT NOT NULL,
  counter INTEGER NOT NULL
);

CREATE TABLE platform_login_attempts (
  email TEXT NOT NULL,
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE INDEX platform_login_email ON platform_login_attempts(email, at);
CREATE INDEX platform_login_ip ON platform_login_attempts(ip, at);
CREATE INDEX platform_login_expiry ON platform_login_attempts(at);
