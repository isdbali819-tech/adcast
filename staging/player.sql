CREATE TABLE IF NOT EXISTS stage_lists(
 id TEXT PRIMARY KEY, tenant TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL,
 items TEXT NOT NULL CHECK(json_valid(items)), updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stage_screens(
 id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, code TEXT UNIQUE,
 tenant TEXT REFERENCES tenants(id), name TEXT, playlist TEXT REFERENCES stage_lists(id) ON DELETE SET NULL,
 expires INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS stage_screen_expiry ON stage_screens(expires);
