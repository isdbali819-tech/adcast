# Midtrans sandbox integration

Base: super-admin portal feature branch. No deployment or remote migrations authorized.

Use hosted Snap checkout, server-side plan pricing, authenticated tenant checkout and status endpoints, and a narrowly scoped public webhook. Verify signature using the configured account-specific scheme and independently retrieve transaction status. Match order, amount, currency and transaction identity before granting entitlement. Use atomic D1 conditional updates with audit records; retry tenant plan conflicts without double activation. Preserve manual QRIS and isolate gateway lifecycle. Refunds require administrator review. Feature flag defaults off. Store credentials only as Worker secrets.

Acceptance: mocked checkout, invalid signature, mismatched amount, pending, settlement, concurrent duplicate webhook, rollback, tenant isolation, manual billing regression, admin monitoring, typecheck, tests and build. Real sandbox checkout requires separately approved staging deployment. Never merge or deploy automatically.
