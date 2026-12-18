CREATE TABLE IF NOT EXISTS stage_drive_tenants (
  account TEXT PRIMARY KEY REFERENCES storage_accounts(id) ON DELETE CASCADE,
  tenant TEXT NOT NULL REFERENCES tenants(id)
);
CREATE INDEX IF NOT EXISTS stage_drive_tenants_owner ON stage_drive_tenants(tenant);
