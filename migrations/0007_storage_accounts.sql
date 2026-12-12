-- Operator-managed storage accounts. Existing media and R2 bindings remain unchanged.
CREATE TABLE storage_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('gdrive')),
  provider_subject TEXT NOT NULL,
  label TEXT NOT NULL,
  encrypted_refresh_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','reauth_required')),
  priority INTEGER NOT NULL DEFAULT 100,
  quota_limit_bytes INTEGER CHECK (quota_limit_bytes IS NULL OR quota_limit_bytes >= 0),
  quota_used_bytes INTEGER CHECK (quota_used_bytes IS NULL OR quota_used_bytes >= 0),
  quota_checked_at INTEGER,
  sync_started_at INTEGER,
  resume_paused INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(provider, provider_subject)
);
CREATE INDEX storage_accounts_routing_idx ON storage_accounts(status, priority);
-- OAuth state is single-use and bound to the initiating operator session.
CREATE TABLE storage_oauth_states (
  state_hash TEXT PRIMARY KEY,
  operator_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  encrypted_verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX storage_oauth_states_expiry_idx ON storage_oauth_states(expires_at);
CREATE INDEX storage_oauth_operator_idx ON storage_oauth_states(operator_id, expires_at);
