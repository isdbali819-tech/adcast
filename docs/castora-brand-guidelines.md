# Castora — Brand Guidelines (Source of Truth)

Updated: 27 December 2026. Status: documented from actual QA landing page source. Applies to website, app, WhatsApp Business, catalog and promotional assets.

## Canonical brand assets

- Official horizontal logo (for dark backgrounds): [public/brand/logo-dark.svg](../public/brand/logo-dark.svg)
- Official icon (for small square/circular avatars): [public/icon.svg](../public/icon.svg)
- Live UI styling: [public/landing/landing.css](../public/landing/landing.css)
- Landing page HTML: [public/landing/index.html](../public/landing/index.html)
- Landing page RPD: [rpd-castora-landing-page.md](./rpd-castora-landing-page.md)

Use these SVGs directly for production artwork. AI-generated logo illustrations are concept previews only and are **not** exact official brand assets.

## Color system

| Token | Hex | Use |
| --- | --- | --- |
| Navy / background | `#080D2D` | Primary dark background |
| Panel | `#101A3C` | Cards/panels |
| Electric blue | `#1248FF` | Primary CTA / blue logo gradient |
| Cyan | `#00C6FF` | Logo gradient |
| Purple | `#B343FF` | Logo gradient |
| Pink | `#FF477E` | Logo gradient |
| Yellow | `#FFC43D` | Logo gradient |
| Light text | `#F7F8FF` | Main text |
| Secondary text | `#CBD4F2` | Supporting copy |

Logo gradient paths in the SVG must be preserved. Navy + blue + multicolor gradient is the brand identity; emerald green/gold promotional backgrounds are **not** the official primary palette.

## Typography and style

- Primary font: **Plus Jakarta Sans** (web CSS fallback: system-ui, sans-serif).
- Modern, clean, high-contrast, technology-oriented design; consistent spacing, padding, and icon weights.
- Product positioning: digital signage for hospitality, restaurants/cafes, retail, clinics and service businesses — not hotel-only.
- Approved landing page headline: **Satu dashboard. Semua layar bisnis.**

## WhatsApp Business profile

- Use the **exact official icon SVG** centered on navy `#080D2D` with generous safe space for circular cropping.
- If using a wordmark version, use official `logo-dark.svg` rather than redrawing the type or icon. Icon-only is preferable for small avatars.
- Avoid fine-print taglines, tiny TVs, industry icons, gold frames, decorative leaves, and unrelated green/gold palettes.
- Any AI-rendered concept should be labeled as a mockup until replaced with actual SVG artwork.

## Cross-channel QA checklist

1. Verify the icon shape matches `public/icon.svg` exactly.
2. Verify primary background, CTA blue, typography and text contrast against `public/landing/landing.css`.
3. Check circular avatar cropping and legibility at small sizes.
4. Apply the same identity across website, app, WhatsApp catalog, profile and promotions.
5. Keep all rebranding work in QA until approved; no production rollout from this documentation change.
