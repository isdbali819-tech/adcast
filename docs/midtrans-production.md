# Midtrans production release

This release targets the existing Worker `cast`, production D1 `adcast`, R2
`adcast-media`, and custom domain `tv.yudisadi.my.id`. Never use the QA
Worker, database, or credentials for real payments.

## Before rollout

- Confirm the receiving merchant and production settlement account with its owner.
- Confirm production QRIS (GoPay acquirer), BNI VA and Mandiri VA in the merchant
  dashboard. BCA and ShopeePay must remain unavailable until activated and tested.
- Store the production Midtrans Server Key as the Worker secret
  `MIDTRANS_PRODUCTION_SERVER_KEY` (never Git, chat, or a public variable).
- Production uses `MIDTRANS_MODE=production` and `MIDTRANS_LIVE_ENABLED=0`
  for the initial deployment. The latter disables new live orders and checkout sessions but
  allows existing production transactions to be reconciled.
- Set the Midtrans production notification URL to
  `https://tv.yudisadi.my.id/api/billing/midtrans/notification`.
  Snap also sets this notification URL per transaction, and the finish callback
  points to the production package page. The backend trusts only a separate
  authenticated Midtrans status API query, not the notification payload.
- Verify the production D1 migration history; take a Time Travel bookmark.
  Apply only missing migrations 0013 and 0014, once. QA already has 0013
  schema manually applied, so do not blindly apply it there.
- Validate the production build, preserve existing bindings, and record the
  currently deployed Worker version before rollout. Deploy with live gate off.
  Smoke-test login, playback, uploads, Drive connectivity, quota and admin portal.
- Once the owner approves a controlled real-money test, set `MIDTRANS_LIVE_ENABLED=pilot` and `MIDTRANS_PILOT_TENANT` to the
  designated test tenant ID, verify amount, notifications and plan
  expiry/storage/device limits. Confirm the merchant received the settlement.
  On failure turn the gate off; preserve orders and reconcile existing payments.
- Enable live payments for all tenants (`MIDTRANS_LIVE_ENABLED=1`) only after successful end-to-end testing.
  Keep the production gate value synchronized with the deployed Wrangler config
  so later builds do not unintentionally re-disable it.

## Rollback
Disable new live payments first. For unrelated application regressions, restore
the recorded prior Worker version only after preserving the ability to reconcile
already-issued live orders. Additive D1 columns should not require a rollback;
never restore a database snapshot over newer tenant changes or paid orders.
