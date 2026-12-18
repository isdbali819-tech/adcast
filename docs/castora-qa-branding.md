# Castora Classic — QA visual refresh

Scope: QA only. The Castora brand kit provides the vector logo, icon and blue/navy color palette. The new sign-in, registration and two-step authentication layouts share a responsive split layout with the separate super-admin login. The desktop hero is an original AI-generated architectural photo of a contemporary Bali hotel lobby and digital display, compressed to WebP at `public/brand/login-hero.webp`. Mobile omits the visual panel to prioritize the form.

The tenant shell retains the tenant's own name, logo and accent color. Castora branding is separate. The player pairing screen, page titles, PWA manifest, favicon and user-facing payment/storage text use Castora. Google sign-in and registration availability continue to follow the existing auth config; there is no new password-reset flow.

No changes to API endpoints, session cookies, installed device tokens, local-storage keys, cache names, database schema, storage bindings, QRIS/Midtrans, deployment configuration, or production domain. The authenticator issuer is retained internally for compatibility. No production merge is included; port this visual diff onto the actual production branch rather than merging the older QA backend wholesale.
