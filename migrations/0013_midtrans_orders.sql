CREATE TABLE midtrans_orders (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES tenants(id),
 request_id TEXT NOT NULL,
 plan TEXT NOT NULL CHECK(plan IN ('pro','business')),
 months INTEGER NOT NULL CHECK(months IN (1,12)),
 days INTEGER NOT NULL CHECK(days IN (30,365)),
 amount INTEGER NOT NULL CHECK(amount > 0),
 status TEXT NOT NULL DEFAULT 'creating' CHECK(status IN ('creating','pending','paid','expired','cancelled','denied','review')),
 transaction_id TEXT UNIQUE,
 provider_status TEXT,
 redirect_url TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 activated_at INTEGER,
 UNIQUE(tenant_id,request_id)
);
CREATE INDEX midtrans_orders_tenant ON midtrans_orders(tenant_id,created_at);
CREATE INDEX midtrans_orders_status ON midtrans_orders(status,updated_at);
