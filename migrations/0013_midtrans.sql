-- Already present in the QA database; for new databases only until migration history is reconciled.
ALTER TABLE orders ADD COLUMN provider TEXT NOT NULL DEFAULT 'manual' CHECK (provider IN ('manual','midtrans'));
ALTER TABLE orders ADD COLUMN checkout_url TEXT;
ALTER TABLE orders ADD COLUMN checkout_started_at INTEGER;
DROP INDEX idx_orders_open_amount;
CREATE UNIQUE INDEX idx_orders_open_amount ON orders(amount) WHERE status='pending' AND provider='manual';
CREATE UNIQUE INDEX idx_orders_midtrans_pending ON orders(tenant_id) WHERE status='pending' AND provider='midtrans';
