ALTER TABLE storage_accounts ADD COLUMN platform_managed INTEGER NOT NULL DEFAULT 0
  CHECK (platform_managed IN (0, 1));

CREATE TABLE tenant_managed_drive (
  tenant TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  account TEXT NOT NULL REFERENCES storage_accounts(id)
);
