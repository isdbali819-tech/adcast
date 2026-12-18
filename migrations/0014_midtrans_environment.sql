-- Pin existing gateway orders to sandbox; production has no existing gateway orders.
ALTER TABLE orders ADD COLUMN payment_environment TEXT CHECK (payment_environment IN ('sandbox','production'));
UPDATE orders SET payment_environment='sandbox' WHERE provider='midtrans' AND payment_environment IS NULL;
