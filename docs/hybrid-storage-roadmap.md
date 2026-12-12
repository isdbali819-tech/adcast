# AdCast — Roadmap Hybrid Storage
Tanggal: 12 Desember 2026. Status: rancangan disetujui, belum diimplementasikan.

## Tujuan
Pertahankan upload melalui dashboard AdCast, dengan Cloudflare R2 dan beberapa akun Google Drive yang dikelola superadmin. Pelanggan tidak perlu login Google untuk upload atau playback. Video lama tetap di R2; playlist, jadwal, pairing, broadcast dan isolasi tenant tetap berjalan.

## Baseline
Worker produksi cast, tv.yudisadi.my.id, D1 dan bucket adcast-media. Upload multipart R2 8 MiB. Kuota per tenant: Gratis 0 GiB (tautan saja), trial 1 GiB/7 hari, Pro 20 GiB, Bisnis 100 GiB. Batas item 10/200/200/1000. Snapshot R2 pemeriksaan 12 Desember: 1.62 GB, 23 objek. Ini bukan kuota tetap. Referensi kode: src/shared/plans.ts, src/shared/types.ts, src/web/lib/upload.ts, src/worker/routes/media.ts, src/worker/lib/plan.ts, wrangler.jsonc.

## Arsitektur
Dashboard -> Worker Smart Storage Router -> R2 atau Google Drive account -> metadata D1 -> endpoint media terautentikasi -> TV player/cache lokal.
Google Drive menjadi tambahan, bukan pengganti R2. Satu file berada di satu akun; kapasitas tidak benar-benar digabung. Akun 15 GB berbagi kuota dengan Gmail/Photos. Gunakan akun yang sah sesuai ketentuan Google; jangan mengakali kuota API atau batas layanan. Contoh nominal 3 akun x 15 GB + 10 GB free allowance R2 = 55 GB, sebelum penggunaan lain. R2 dapat tumbuh berbayar.

## Storage Manager (superadmin)
- Hubungkan beberapa akun melalui OAuth consent; tampilkan label, provider, kapasitas aktual, terpakai, tersedia, status, prioritas dan waktu sinkronisasi.
- Tambah akun tanpa deploy ulang. Pause upload baru tanpa memutus playback file lama; disconnect hanya setelah migrasi atau konfirmasi dampak.
- Mode Smart Auto (usulan awal: Drive dahulu, R2 fallback dengan batas anggaran), Load Balance berdasarkan ruang tersedia, R2 Priority, dan Manual khusus admin.
- Monitoring penggunaan per tenant/provider, alert mendekati batas, audit log, retry dan status akun bermasalah.
- Opsional fase berikutnya: storage milik tenant (BYOS), OneDrive, Dropbox, external URL/NAS, Backblaze B2. Jangan campur kredensial tenant.

## Upload
1. Pelanggan memilih file di dashboard seperti sekarang.
2. Validasi format MP4/WebM, metadata, izin, kuota tenant dan jumlah media. Kuota paket tetap berlaku lintas provider.
3. Router memilih akun sehat dengan ruang cukup untuk seluruh file; reservasi kapasitas secara atomik untuk mencegah race. Jika tidak tersedia, fallback sesuai kebijakan dan anggaran atau tampilkan pesan jelas.
4. R2 memakai multipart yang ada; Drive memakai resumable upload melalui backend, chunk 8 MiB dapat diadaptasi (kelipatan 256 KiB). Jangan buffer seluruh file atau mengirim token OAuth ke klien. Retry dengan offset yang dikonfirmasi provider; fallback hanya setelah cleanup/reservasi aman.
5. Verifikasi ukuran, format dan keberhasilan upload; simpan metadata D1, provider, storage account ID, remote file ID, tenant, ukuran, MIME, durasi, status. Tandai ready hanya setelah validasi. Bersihkan upload gagal/terbengkalai.
6. Video muncul di galeri, playlist dan jadwal seperti sekarang. Delete dan purge paket harus mendukung semua provider.
Usulan batas per video: Pro 500 MB, Bisnis 2 GB; belum keputusan final. Kompresi opsional setelah uji kualitas dan perangkat.

## Playback
TV menggunakan endpoint media AdCast, bukan link publik Drive atau token Google. Worker memvalidasi otorisasi tenant/device, mengambil file privat melalui Drive API, meneruskan byte ranges dan header HTTP yang benar. Stream tanpa buffering penuh. Cache lokal per ID/versi jika perangkat mendukung; eviksi sesuai kapasitas, retry/backoff dan penanganan offline. Uji seek, loop, playlist, jadwal dan banyak TV. Drive bukan CDN: batas download/API, latency dan bandwidth harus diuji. Jika cache gagal, jangan menjanjikan sekali download. Pertimbangkan R2 untuk distribusi yang lebih andal.

## Security dan data
OAuth scope minimal drive.file bila memadai, offline access, state/CSRF, PKCE bila sesuai. Refresh token terenkripsi dengan kunci Worker secret, tidak pernah di log, repo, dashboard atau TV. Validasi callback, refresh/revoke dan reconnect. Periksa OAuth consent/verification dan batas token mode testing sebelum produksi. File privat, folder aplikasi, isolasi tenant, audit, rate limit. Tabel storage_accounts, upload_sessions/reservations, dan kolom provider/account/remote ID di media; migrasi kompatibel dengan R2 lama. Jangan simpan rahasia atau data akun pribadi di repo publik.

## Tahapan
- [ ] 1. Multi-account OAuth, D1 migration, Storage Manager, quota sync dan security review.
- [ ] 2. Hybrid upload router, resumable Drive upload, reservasi, cleanup, fallback dan budget guard.
- [ ] 3. Hybrid player: authenticated range streaming, cache, retry, uji perangkat nyata dan beban.
- [ ] 4. Migrasi antar-storage (copy, verify, switch metadata, baru delete sumber), monitoring, alert dan laporan biaya.
- [ ] 5. Evaluasi BYOS dan provider lain bila diperlukan.

## Acceptance dan rollout
Uji upload 100/250/500 MB, file besar sesuai paket, upload terputus, akun penuh, token dicabut, concurrency, tenant isolation, delete/purge, playback range/cache, regresi R2. Uji di dev/staging dengan resource terpisah, feature flag, backup D1 dan rollback; jangan aktifkan produksi sebelum lulus. Ukur biaya operasi, latency dan batas Drive. Tidak ada migrasi otomatis video lama.
Keputusan terbuka: akun milik operator vs tenant (fase awal operator), anggaran fallback, batas per file, retention/cache, kebijakan migrasi dan OAuth production approval. Tidak ada perubahan runtime pada commit dokumentasi ini.

## Referensi
- https://developers.google.com/workspace/drive/api/guides/manage-uploads
- https://developers.google.com/workspace/drive/api/guides/manage-downloads
- https://developers.google.com/workspace/drive/api/guides/api-specific-auth
- https://developers.google.com/workspace/drive/api/guides/limits
- https://developers.cloudflare.com/r2/pricing/
