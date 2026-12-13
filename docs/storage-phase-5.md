# Phase 5 AdCast · Evaluasi penyimpanan

## Hasil staging

Dashboard berhasil memutar video 56.207.546 byte setelah pemindahan Drive ke R2. Playlist masih merujuk video yang sama dan cadangan Drive tercatat. Satu TV masih ditugaskan ke playlist, tetapi waktu terakhir terlihat mendahului pemindahan. Uji TV fisik dari R2 masih terbuka.

## Urutan pilot

1. Google Drive milik tenant. Gunakan izin per file dan OAuth terpisah untuk setiap koneksi. Ikat identitas akun, status, kuota, dan media ke satu tenant. Simpan token di server dengan enkripsi yang terikat pada tenant dan akun. Operator TV memakai sesi layar AdCast.
2. Backblaze B2. Evaluasi untuk arsip. Uji S3 multipart, pemutaran Range, biaya operasi, dan transfer ke Worker sebelum dipakai untuk banyak layar.
3. OneDrive. Tunda hingga ada kebutuhan Microsoft 365. Uji penanganan URL unduhan sementara dan penggantian kredensial di server.

## Kriteria penerimaan pilot

- Dua tenant uji memakai dua akun Google berbeda. Upload otomatis hanya memilih akun dengan kepemilikan tenant yang cocok.
- Session tenant kedua gagal membaca, menyalin, menghapus, atau menghubungkan ulang video dan penyimpanan tenant pertama.
- Putuskan izin di satu akun, periksa label perlu otorisasi ulang, kemudian hubungkan ulang akun yang sama tanpa mengubah ID video atau playlist.
- Uji unggahan terputus, quota habis, pemutaran di TV, seek, loop, serta pemulihan dari cache.
- Lakukan pengukuran dengan cache kosong setelah perpindahan ke R2. Bandingkan waktu mulai dan jumlah byte yang ditransfer dengan pemutaran dari Drive.
- Pisahkan biaya storage, operasi, dan transfer dalam perhitungan. Gunakan tarif aktual dari billing akun untuk laporan.

## Sumber

- [Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [Backblaze S3-compatible API](https://www.backblaze.com/docs/cloud-storage-s3-compatible-api)
- [Backblaze B2 pricing](https://www.backblaze.com/cloud-storage/pricing)
- [Microsoft Graph driveItem content](https://learn.microsoft.com/en-us/graph/api/driveitem-get-content?view=graph-rest-1.0)
- [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## Implementasi pilot staging

Terapkan staging/drive-tenants.sql setelah migrasi akun Drive. Pasangkan akun lama hanya setelah kepemilikannya terverifikasi. Staging saat ini memiliki satu tenant dan satu akun Drive. Penambahan akun melalui OAuth mengaitkan akun baru dengan tenant sesi operator. Koneksi yang dimiliki tenant lain ditolak, termasuk saat menghubungkan ulang. Upload, playback, migrasi, sinkronisasi, dan pengaturan akun memakai pemilik koneksi untuk membatasi akses. Referensi video tetap stabil.

Pemilik tenant staging dapat membuka /tenant-storage dengan akun AdCast yang sudah disiapkan. Login memakai formulir yang sama dengan autentikasi AdCast, termasuk verifikasi 2FA bila aktif. Pemilik tenant dapat menyambungkan, menyinkronkan, atau menghubungkan ulang akun Drive milik tenant sesi. Dari /storage mereka dapat mengunggah video dan mengelola playlist serta layar tenant. Pengaturan kuota dan pemantauan migrasi tersedia bagi operator Super Admin staging.

Uji penerimaan dengan dua akun Google nyata memerlukan dua tenant staging dengan pemilik yang berbeda. Siapkan pemilik lewat prosedur akun AdCast yang berlaku. Pastikan tiap akun Google memenuhi aturan pengguna uji project OAuth. Hubungkan akun melalui portal masing-masing dan bandingkan hasil daftar penyimpanan. Upload satu video per tenant dan pasangkan masing-masing ke layar uji. Pastikan TV memainkan salinan R2 setelah cache dibersihkan atau pada perangkat yang belum pernah memutar video tersebut. Catat hasil sebelum rollout produksi.

### Tenant kedua dan login Google

Terapkan staging/google-owners.sql sebelum menambahkan pemilik pilot. Entri eksplisit mengikat pengguna AdCast ke satu tenant. Login Google portal memerlukan email terverifikasi, peran pemilik aktif, dan identitas Google yang konsisten. Akun dengan TOTP lokal tetap menggunakan jalur login AdCast.

Pemutaran video R2 di TV fisik dikonfirmasi oleh operator. OAuth Drive untuk tenant kedua masih memerlukan persetujuan pemilik akun Google.

## Persiapan rilis aplikasi utama

Cabang integrasi menambahkan menu Kuota tenant pada dashboard React. Migrasi 0008 menambahkan kuota khusus opsional dan menjaga batas paket sebagai nilai default. Reservasi ukuran upload video dan foto dicek di dalam pernyataan tulis D1. Kuota khusus mempertahankan video setelah paket berakhir. Menyetel kembali ke kuota paket mengembalikan aturan retensi paket.

Worker produksi cast memakai database dan bucket yang berbeda dari pilot. Sebelum rollout, hubungkan penyimpanan melalui alur akun produksi serta gunakan konfigurasi ADMIN_EMAILS dan OAuth khusus produksi. Koneksi Drive dari pilot membutuhkan persetujuan ulang pada client produksi. Verifikasi integrasi upload, pembacaan byte range, pembatalan, dan penghapusan dengan Worker dan database pengujian aplikasi utama. Sertakan video R2 yang sudah ada dalam uji regresi. Deploy workflow produksi berjalan dari main setelah typecheck, tes, build, dan migrasi D1.

### Kandidat rilis penyimpanan hybrid

Migrasi 0009 membuat relasi akun Drive dan tenant di aplikasi utama. Data pilot tetap di database staging. Video lama di R2 memakai jalur baca dan tulis yang sama. Endpoint media produksi membaca file Drive dengan otorisasi tenant atau perangkat TV yang sudah dipasangkan, meneruskan rentang byte, dan menyembunyikan ID penyimpanan serta kredensial. AdCast memindahkan file Drive ke Sampah saat pemilik tenant menghapusnya. Foto dan thumbnail tetap di R2.

1. Terapkan migrasi 0008 dan 0009 pada database uji aplikasi utama, lalu jalankan build dan uji regresi R2. Pakai Worker dengan origin HTTPS tetap, database dan bucket uji, serta klien OAuth yang telah diizinkan untuk origin itu.
2. Isi DRIVE_ORIGIN dengan origin dashboard, DRIVE_CLIENT_ID dan DRIVE_CLIENT_SECRET dari klien OAuth web yang memiliki callback /api/storage/callback, serta DRIVE_KEY baru sebagai secret 32 byte dalam format Base64URL. Pastikan fetch_redirect_error tersedia pada konfigurasi Worker. Siapkan ADMIN_EMAILS bagi Super Admin kuota. Aktifkan DRIVE_HYBRID_ENABLED=1 setelah akun uji tersedia.
3. Jalankan ulang uji Drive pada dashboard utama. Hubungkan dua akun sebagai pemilik tenant berbeda. Uji upload, seek, replay, TV fisik, koneksi dicabut, dan pemulihan. Pastikan laporan kuota mencakup video Drive dan R2. Pastikan konfigurasi OAuth siap untuk pengguna yang dituju sebelum membuka akses.
4. Rilis terbatas dengan feature flag awalnya mati dan aktifkan setelah konfigurasi selesai. Saat fitur dimatikan, upload baru kembali menggunakan R2 dan file Drive yang sudah ada masih dapat diputar selama kredensialnya aktif. Pertahankan versi Worker yang bisa membaca Drive setelah ada file Drive di database produksi. Pengembalian ke Worker yang lebih lama memerlukan pemindahan file aktif ke R2 terlebih dahulu.

### Worker QA aplikasi utama

Dashboard React kandidat rilis tersedia di https://adcast-main-qa.isdbali819.workers.dev dengan D1, R2, dan Durable Object tersendiri. Migrasi 0001–0009 telah diterapkan. AUTH_SIGNUP_DISABLED=1 menutup pendaftaran langsung dan pendaftaran otomatis lewat Google. Pemilik kedua tenant pilot sudah dibuat di database QA tanpa kata sandi.

Gunakan klien OAuth web QA yang mengizinkan kedua callback berikut.

- https://adcast-main-qa.isdbali819.workers.dev/api/auth/google/callback
- https://adcast-main-qa.isdbali819.workers.dev/api/storage/callback

Tambahkan DRIVE_CLIENT_ID dan DRIVE_CLIENT_SECRET sebagai konfigurasi Worker QA. Simpan client secret sebagai Secret. Wrapper QA memakai pasangan yang sama untuk login dan otorisasi penyimpanan. DRIVE_KEY dan DRIVE_ORIGIN telah dipasang. Pastikan kedua pemilik pilot termasuk pengguna uji bila layar persetujuan Google masih dalam mode Testing.

### Kesiapan rilis penyimpanan kelolaan AdCast

QA Pilot 2 berhasil mengunggah video Naya ke Drive kelolaan AdCast. D1 mencatat status siap tayang dan file Drive tanpa salinan R2. Operator mengonfirmasi pemutaran di TV fisik. Uji lokal mencakup isolasi tenant, penyembunyian label penyedia, pemutaran setelah penetapan Drive dicabut, serta pemutaran setelah unggahan Drive dinonaktifkan.

1. Rilis kode dan migrasi 0007–0010 lewat workflow produksi. Pertahankan `DRIVE_HYBRID_ENABLED=0` saat deploy pertama. Periksa login, unggah R2, dan pemutaran TV yang sudah terpasang.
2. Siapkan klien OAuth Web khusus produksi. Aktifkan Drive API, daftarkan callback `/api/storage/callback` pada origin dashboard produksi, dan gunakan akses per file `drive.file`. Gunakan status publikasi OAuth yang sesuai untuk pengguna produksi sebelum mengaktifkan fitur.
3. Tambahkan `fetch_redirect_error` ke `compatibility_flags` pada konfigurasi Wrangler yang dipakai workflow produksi. Pasang `DRIVE_ORIGIN` sebagai origin dashboard. Gunakan Worker Secrets untuk `DRIVE_CLIENT_ID`, `DRIVE_CLIENT_SECRET`, `DRIVE_KEY` dan `ADMIN_EMAILS`. Buat kunci enkripsi produksi baru berupa 32 byte Base64URL. Pertahankan daftar admin yang sudah berlaku dan kunci Drive yang dipakai untuk mengenkripsi akun terhubung. Konfigurasi login Google UI, jika digunakan, memakai `GOOGLE_CLIENT_ID` dan `GOOGLE_CLIENT_SECRET` tersendiri.
4. Setelah konfigurasi siap, aktifkan `DRIVE_HYBRID_ENABLED=1`. Hubungkan Drive kelolaan AdCast dari menu Kuota penyimpanan tenant, lalu tetapkan ke satu tenant pilot produksi. Konfirmasikan bahwa pemilik tenant tetap dapat mengelola Drive miliknya, unggahan video baru tersimpan di Drive kelolaan AdCast, halaman Media menyembunyikan penyedia, dan TV dapat memutar dan melakukan seek.
5. Jika perlu menghentikan rollout, set `DRIVE_HYBRID_ENABLED=0`. Unggahan baru kembali ke R2. Biarkan kredensial Drive dan versi Worker yang mendukung playback Drive tetap aktif agar video yang sudah tersimpan di Drive masih bisa diputar.
