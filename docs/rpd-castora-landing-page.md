# RPD Addendum — Castora Landing Page

Tanggal: 25 Desember 2026
Status: desain disetujui; implementasi belum dimulai.

## Keputusan desain
- Gunakan mockup desktop dan mobile final yang disetujui pengguna dalam percakapan Landing Page Project AdCast.
- Pertahankan identitas visual Castora: aksen warna, tipografi, logo, padding dan konsistensi branding aplikasi. Jangan mengganti desain bagian lain yang telah disetujui.
- Mobile: gunakan layout yang bersih, modern, mudah dipahami calon pelanggan; kembalikan jarak antarfitur ke versi sebelumnya yang lebih lega.
- Bagian “Mulai dalam 3 langkah”: gunakan layout opsi B dengan ikon opsi A.
- Pertahankan footer terbaru yang telah disetujui.
- Desktop: ikuti mockup desktop yang disetujui; adaptasi tablet secara responsif tanpa mengubah identitas desain.
- Referensi gambar mockup asli belum tersedia dalam checkpoint ini. Ambil kembali dari percakapan desain sebelum implementasi; jangan menganggap spesifikasi teks sebagai pengganti visual final. Warna hex, ukuran dan aset belum diverifikasi.

## Checkpoint teknis
- Repository: isdbali819-tech/adcast; akses baca, push dan admin terverifikasi.
- Branch qa dan release/castora-branding tersedia; main tidak diubah.
- package.json pada qa telah diperiksa: React 19, TypeScript, Tailwind CSS 4, Vite, Hono, Cloudflare Workers, Vitest.
- README telah diperiksa. wrangler.toml tidak ditemukan; konfigurasi QA aktual masih perlu diverifikasi (termasuk kemungkinan wrangler.jsonc).
- Belum ada perubahan kode aplikasi, build, testing atau deployment landing page. Eksekusi penuh tertunda sampai kemampuan pengerjaan tersedia kembali.

## Rencana lanjutan
1. Pulihkan mockup desktop/mobile final dan periksa aset branding serta struktur frontend aktual di qa dan release/castora-branding.
2. Verifikasi Cloudflare account, target QA, konfigurasi dan workflow; pastikan tidak mengarah ke production.
3. Implementasikan landing page responsif menggunakan stack existing; hubungkan CTA ke alur existing yang benar.
4. Jalankan typecheck, test, build dan pengujian visual desktop/tablet/mobile; periksa overflow, spacing, navigasi, aksesibilitas dan regresi login.
5. Commit perubahan ke jalur QA yang telah diverifikasi, deploy QA saja, verifikasi URL dan berikan preview kepada pengguna.
6. Tunggu persetujuan pengguna sebelum production atau migrasi akun bisnis baru.

## Batasan
Jangan mengubah production, main, database, pembayaran Midtrans, storage R2/Google Drive, player, tenant/super-admin atau proyek DMC lainnya. Tidak menambah layanan berbayar tanpa persetujuan. Migrasi akun ditunda hingga review QA selesai.
