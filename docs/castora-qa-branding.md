# Castora Classic — QA visual refresh

Scope: QA only. The Castora brand kit provides the vector logo, icon and blue/navy color palette. The new sign-in, registration and two-step authentication layouts share a responsive split layout with the separate super-admin login. The desktop hero is an original AI-generated architectural photo of a contemporary Bali hotel lobby and digital display, compressed to WebP at `public/brand/login-hero.webp`. Mobile omits the visual panel to prioritize the form.

The tenant shell retains the tenant's own name, logo and accent color. Castora branding is separate. The player pairing screen, page titles, PWA manifest, favicon and user-facing payment/storage text use Castora. Google sign-in and registration availability continue to follow the existing auth config; there is no new password-reset flow.

No changes to API endpoints, session cookies, installed device tokens, local-storage keys, cache names, database schema, storage bindings, QRIS/Midtrans, deployment configuration, or production domain. The authenticator issuer is retained internally for compatibility. No production merge is included; port this visual diff onto the actual production branch rather than merging the older QA backend wholesale.

## Second pass: consistent workspace and admin portal

- Tenant sign-in uses a discreet 44px footer link “Portal admin” with a shield icon. The logo/header is clear of admin actions. The separate super-admin sign-in has its own password visibility toggle and unchanged authentication.
- Desktop tenant and admin sidebars, mobile tenant tabs, scrollable admin mobile navigation, workspace theme, light/dark colors, shared page headers, controls, dialogs, cards, data lists, and tables share Castora styling. Admin dark mode uses the existing saved preference.
- Tenant dashboard adds live counts sourced from existing devices: total, online, playing and troubled. No change to statuses, permissions, broadcast or payment logic.
- Plans, payment history, media, playlists, schedules, device management, stats, account settings, activity, storage and admin pages use shared styling; CSV filenames now use Castora. TV pairing uses the Castora navy background; active playback keeps its black stage, device-token keys and tenant branding unchanged.
- Frontend-only except one text-only storage error rename. Existing QRIS/VA logic, live credentials, webhooks, limits, bindings, DB and tenant branding remain intact.

### Production handover gate

Do not merge QA wholesale into main because QA has sandbox-specific payment logic and branch-specific Cloudflare resources. Apply only the two Castora branding commits' UI changes onto the current production head in a separate candidate; if conflicts touch billing, auth, storage, or player code, keep production behavior and reapply only the presentation change. Run typecheck, tests, build, tenant/admin sign-in, plan/payment read-only smoke test, device pairing/playback, and check merchant/live key/webhook settings before any approved production rollout. Never copy QA environment configuration.
