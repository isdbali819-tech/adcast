# RPD Addendum — Castora Landing Page

Tanggal: 26 Desember 2026  
Status: implementasi selesai, testing lulus, deployment Cloudflare QA siap direview.

## Keputusan desain

- Gunakan mockup desktop `Castora Digital Signage Landing Page.png` dan mockup mobile final `Digital signage landing page mockup.png` yang disetujui pengguna.
- Pertahankan identitas visual Castora, warna navy dan biru, logo, tipografi, serta jarak mobile yang lega.
- Desktop mengikuti layout hero dua kolom, daftar fitur dua kolom, tiga langkah dalam kartu, dan footer CTA berlogo.
- Mobile menampilkan hero bertumpuk, tiga manfaat utama, fitur ringkas, dan langkah dengan ikon bulat yang terhubung.
- Tombol demo menyatakan bahwa formulir demo belum tersedia di QA. Tautan masuk menuju aplikasi pilot QA.

## Implementasi

- Landing page statis: `public/landing/index.html` dan `public/landing/landing.css`.
- Preview QA berdiri sendiri pada Worker `castora-landing-qa`; URL: https://castora-landing-qa.isdbali819.workers.dev/.
- Worker dibuat dari sumber halaman dan aset brand melalui `scripts/build-landing-worker.mjs`, dengan konfigurasi `wrangler.landing.jsonc`.
- Tombol masuk diarahkan ke `https://adcast-main-qa.isdbali819.workers.dev/masuk`.
- Worker preview tidak memakai binding database, R2, Durable Object, atau secrets. Worker aplikasi QA dan production tidak diubah.

## Hasil verifikasi

- `npm run test:landing`: lulus; memeriksa desktop/mobile copy, tautan login QA, CSS, hero image, dan respons 404.
- `npm test`: lulus, 11 file test dan 91 test.
- `npm run build`: lulus, termasuk TypeScript dan Vite.
- `npx wrangler deploy --dry-run --config wrangler.landing.jsonc`: lulus.
- Deployment aktif pada Worker `castora-landing-qa`; halaman, logo, hero image, CSS, navigasi dan CTA terlihat pada preview live.

## Deployment QA

- Target terverifikasi: Worker terpisah `castora-landing-qa` dalam akun Cloudflare pengguna.
- `workers.dev` aktif. Deployment ID: `bf758036-536e-43bd-b66b-18671e5ea414`; version: `968df1be-87b5-4150-b54c-bff38194148e`.
- Tidak ada perubahan ke `main`, Worker `adcast-main-qa`, Worker production, database, pembayaran, storage, atau proyek lain.

## Tindak lanjut

- Minta pengguna meninjau preview desktop dan mobile.
- Jangan rollout ke production atau memulai migrasi akun sebelum persetujuan review QA.

