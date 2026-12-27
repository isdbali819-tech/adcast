# RPD Addendum — Castora Landing Page

Tanggal: 26 Desember 2026  
Status: copy lintas bisnis dan CTA demo interaktif selesai, testing lulus, deployment Cloudflare QA siap direview.

## Keputusan desain

- Pertahankan mockup desktop `Castora Digital Signage Landing Page.png`, mockup mobile final `Digital signage landing page mockup.png`, dan identitas visual Castora yang disetujui.
- Lengkapi halaman dengan cuplikan UI jadwal, pemilihan layar, dan pemantauan status agar manfaat produk lebih mudah dipahami.
- Posisi Castora mencakup berbagai bisnis: hospitality, restoran dan kafe, retail, klinik, serta usaha jasa.
- Cara kerja Castora menjelaskan alur mengatur konten dan layar; ikon dan warna mengikuti branding.
- Hero memakai ilustrasi netral dengan contoh tayangan kafe, toko, dan layanan, agar tidak memberi kesan Castora hanya untuk hotel.
- CTA utama “Coba demo Castora” dan CTA penutup “Chat & minta demo” membuka WhatsApp bisnis Castora dengan pesan demo yang sudah terisi. Tautan masuk tetap tersedia di navigasi untuk pengguna akun pilot QA.

## Implementasi

- Landing page: `public/landing/index.html` dan `public/landing/landing.css`.
- Worker preview terpisah: `castora-landing-qa`, URL https://castora-landing-qa.isdbali819.workers.dev/.
- Worker dibuat dari sumber halaman dan aset brand melalui `scripts/build-landing-worker.mjs`, dengan konfigurasi `wrangler.landing.jsonc`.
- CSS menggunakan cache revalidasi dan URL versi agar perangkat memuat layout terbaru.
- Breakpoint responsif mencakup viewport sampai 1024px; hero, kartu fitur, contoh bisnis, langkah, dan CTA menyesuaikan layout mobile.
- Tombol masuk diarahkan ke `https://adcast-main-qa.isdbali819.workers.dev/masuk`.
- CTA demo diarahkan ke WhatsApp bisnis Castora (`wa.me/628577775477`) dengan pesan awal untuk meminta demo sesuai bisnis pengguna.
- Copy manfaat dan contoh bisnis diperluas; istilah spesifik lobi hotel di ringkasan layar, fitur, dan hero diganti dengan kafe, toko, cabang, serta area layanan.
- Ilustrasi hero baru berada di `public/landing/business-showcase.svg` dan disajikan langsung oleh Worker QA.
- Worker preview tidak memakai binding database, R2, Durable Object, atau secrets. Worker aplikasi QA dan production tidak diubah.

## Hasil verifikasi

- `npm run test:landing`: lulus; memeriksa copy desktop/mobile yang inklusif, CTA WhatsApp, contoh bisnis, cache-buster CSS, breakpoint 1024px, link login QA, ilustrasi showcase, dan respons 404.
- `npm test`: lulus, 11 file test dan 91 test.
- `npm run build`: lulus, termasuk TypeScript dan Vite.
- `npx wrangler deploy --dry-run --config wrangler.landing.jsonc`: lulus.
- Preview live dimuat dan diperiksa secara visual pada desktop; judul, tiga kartu fitur, empat contoh penggunaan, langkah, dan CTA terlihat.
- Verifikasi viewport HP perlu dilanjutkan melalui review pengguna; breakpoint, CSS terbaru, dan konten mobile tercakup dalam smoke test.

## Deployment QA

- Target: Worker terpisah `castora-landing-qa` dalam akun Cloudflare pengguna; `workers.dev` aktif.
- Deployment ID: `66cc513c-e266-4fdb-9768-3f4e5a710ecf`; version ID: `3e5fa023-c2de-4383-a920-94c77b132eb2` (27 Desember 2026).
- Tidak ada perubahan ke `main`, Worker `adcast-main-qa`, Worker production, database, pembayaran, storage, atau proyek lain.

## Pembaruan copy dan CTA — 27 Desember 2026

- Headline menjadi “Satu dashboard. Semua layar bisnis.” dan copy menjangkau kafe, restoran, toko, hospitality, klinik, serta layanan lain.
- Hero visual kini menampilkan contoh tayangan untuk kafe, toko, dan layanan, tanpa foto lobi hotel.
- CTA demo berfungsi langsung melalui WhatsApp dengan teks pembuka “Halo Castora, saya ingin mencoba demo Castora untuk bisnis saya.”
- Pemeriksaan ulang: `npm run test:landing` lulus, `npm test` lulus (11 file / 91 test), dan `npm run build` lulus.
- Deployment QA live berhasil; halaman utama menampilkan headline dan CTA baru, SVG showcase termuat (4.925 byte; label KAFE/TOKO/LAYANAN terbaca), dan CSS mengembalikan HTTP 200.

## Ilustrasi kategori bisnis — 27 Desember 2026

- Setiap kartu kategori memakai ilustrasi SVG tersendiri yang dibuat inline dan responsif: suasana hotel tropis saat senja, hidangan restoran, etalase retail dengan produk/tas belanja, serta klinik modern.
- Ilustrasi memiliki label aksesibilitas yang sesuai, menjaga copy kartu tetap kontras dan mudah dibaca.
- Smoke test memeriksa empat ilustrasi dan stylenya; `npm run test:landing` serta `npm test` lulus (11 file / 91 test).
- Deployment QA live menampilkan keempat ilustrasi yang sesuai kategori. Halaman diverifikasi di browser desktop; SVG inline tidak memerlukan request gambar terpisah.
- Deployment ID: `66cc513c-e266-4fdb-9768-3f4e5a710ecf`; version ID: `3e5fa023-c2de-4383-a920-94c77b132eb2`.

## Tindak lanjut

- Minta pengguna meninjau preview pada desktop dan HP.
- Jangan rollout ke production atau memulai migrasi akun sebelum persetujuan review QA.


## Panduan branding lintas kanal — 27 Desember 2026

- Referensi utama logo, warna, font, dan penggunaan di WhatsApp Business serta materi promosi: [Castora Brand Guidelines](./castora-brand-guidelines.md).
- Gunakan SVG asli `public/brand/logo-dark.svg` dan `public/icon.svg`; gambar AI hanya konsep visual, bukan aset logo resmi.
- Palet utama navy `#080D2D`, electric blue `#1248FF`, serta gradasi logo cyan/ungu/pink/kuning; bukan hijau-emas.
- Penambahan ini hanya dokumentasi branch `qa`, tidak mengubah deployment atau production.
