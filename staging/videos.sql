CREATE TABLE IF NOT EXISTS stage_videos (
 id TEXT PRIMARY KEY, tenant TEXT NOT NULL REFERENCES tenants(id),
 fingerprint TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>0),
 account TEXT REFERENCES storage_accounts(id), remote TEXT, upload TEXT,
 parts TEXT NOT NULL DEFAULT '[]', offset INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','ready','deleting')),
 created INTEGER NOT NULL, touched INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0
);
