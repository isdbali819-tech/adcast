CREATE TABLE tenant_storage_limits (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  limit_bytes INTEGER NOT NULL CHECK (limit_bytes BETWEEN 0 AND 54975581388800)
);
