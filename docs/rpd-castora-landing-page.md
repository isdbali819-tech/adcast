# RPD Addendum — Castora Landing Page

Tanggal: 26 Desember 2026  
Status: implementasi diperluas, testing lulus, deployment Cloudflare QA siap direview.

## Keputusan desain

- Pertahankan mockup desktop `Castora Digital Signage Landing Page.png`, mockup mobile final `Digital signage landing page mockup.png`, dan identitas visual Castora yang disetujui.
- Lengkapi halaman dengan cuplikan UI jadwal, pemilihan layar, dan pemantauan status agar manfaat produk lebih mudah dipahami.
- Tambahkan contoh tayangan untuk hotel, restoran, retail, serta klinik dan layanan.
- Cara kerja Castora menjelaskan alur mengatur konten dan layar; ikon dan warna mengikuti branding.
- Tombol demo menjelaskan bahwa formulir demo belum tersedia di QA. Tautan masuk menuju aplikasi pilot QA.

## Implementasi

- Landing page: `public/landing/index.html` dan `public/landing/landing.css`.
- Worker preview terpisah: `castora-landing-qa`, URL https://castora-landing-qa.isdbali819.workers.dev/.
- Worker dibuat dari sumber halaman dan aset brand melalui `scripts/build-landing-worker.mjs`, dengan konfigurasi `wrangler.landing.jsonc`.
- CSS menggunakan cache revalidasi dan URL versi agar perangkat memuat layout terbaru.
- Breakpoint responsif mencakup viewport sampai 1024px; hero, kartu fitur, contoh bisnis, langkah, dan CTA menyesuaikan layout mobile.
- Tombol masuk diarahkan ke `https://adcast-main-qa.isdbali819.workers.dev/masuk`.
- Worker preview tidak memakai binding database, R2, Durable Object, atau secrets. Worker aplikasi QA dan production tidak diubah.

## Hasil verifikasi

- `npm run test:landing`: lulus; memeriksa teks desktop/mobile, konten contoh, cache-buster CSS, breakpoint 1024px, link login QA, aset hero, dan respons 404.
- `npm test`: lulus, 11 file test dan 91 test.
- `npm run build`: lulus, termasuk TypeScript dan Vite.
- `npx wrangler deploy --dry-run --config wrangler.landing.jsonc`: lulus.
- Preview live dimuat dan diperiksa secara visual pada desktop; judul, tiga kartu fitur, empat contoh penggunaan, langkah, dan CTA terlihat.
- Verifikasi viewport HP perlu dilanjutkan melalui review pengguna; breakpoint, CSS terbaru, dan konten mobile tercakup dalam smoke test.

## Deployment QA

- Target: Worker terpisah `castora-landing-qa` dalam akun Cloudflare pengguna; `workers.dev` aktif.
- Deployment ID: `1cedf2f6-8475-433f-be52-3f8e24e80438`; version ID: `cb20661d-8858-4c55-baeb-a92aa41a10a8`.
- Tidak ada perubahan ke `main`, Worker `adcast-main-qa`, Worker production, database, pembayaran, storage, atau proyek lain.

## Tindak lanjut

- Minta pengguna meninjau preview pada desktop dan HP.
- Jangan rollout ke production atau memulai migrasi akun sebelum persetujuan review QA.
