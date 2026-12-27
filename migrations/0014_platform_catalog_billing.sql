CREATE TABLE plan_catalog (
  id TEXT PRIMARY KEY CHECK (id IN ('pro','business')),
  label TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  rules_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

INSERT INTO plan_catalog (id,label,price,rules_json,updated_at) VALUES
('pro','Pro',99000,'{"maxDevices":10,"maxBranches":5,"maxUsers":10,"maxMedia":200,"maxPlaylists":1000000000,"maxSchedules":1000000000,"maxStorage":21474836480,"branding":true,"statsDays":30}',0),
('business','Bisnis',299000,'{"maxDevices":50,"maxBranches":25,"maxUsers":50,"maxMedia":1000,"maxPlaylists":1000000000,"maxSchedules":1000000000,"maxStorage":107374182400,"branding":true,"statsDays":90}',0);

CREATE TABLE promo_codes (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent','fixed')),
  discount_value INTEGER NOT NULL CHECK (discount_value > 0),
  starts_at INTEGER,
  ends_at INTEGER,
  max_uses INTEGER,
  uses_count INTEGER NOT NULL DEFAULT 0,
  eligible_plan TEXT CHECK (eligible_plan IS NULL OR eligible_plan IN ('pro','business')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE platform_audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_platform_audit_created ON platform_audit_logs(created_at DESC);

ALTER TABLE orders ADD COLUMN discount_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN promo_code TEXT;
ALTER TABLE orders ADD COLUMN invoice_number TEXT;
CREATE UNIQUE INDEX idx_orders_invoice_number ON orders(invoice_number) WHERE invoice_number IS NOT NULL;
CREATE INDEX idx_orders_invoice_list ON orders(status,decided_at DESC);
UPDATE orders SET invoice_number='CAST-'||strftime('%Y%m',decided_at/1000,'unixepoch')||'-'||upper(id)
WHERE status='paid' AND invoice_number IS NULL AND decided_at IS NOT NULL;
