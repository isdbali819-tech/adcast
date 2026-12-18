CREATE TABLE drive_tenants (
  account TEXT PRIMARY KEY REFERENCES storage_accounts(id) ON DELETE CASCADE,
  tenant TEXT NOT NULL REFERENCES tenants(id)
);
CREATE INDEX drive_tenants_owner ON drive_tenants(tenant);

ALTER TABLE media ADD COLUMN drive_account TEXT REFERENCES storage_accounts(id);
ALTER TABLE media ADD COLUMN drive_file TEXT;
ALTER TABLE media ADD COLUMN drive_session TEXT;
ALTER TABLE media ADD COLUMN drive_lease INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media ADD COLUMN drive_written_at INTEGER;
CREATE INDEX media_drive_usage ON media(drive_account, drive_written_at);
