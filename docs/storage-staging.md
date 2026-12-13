# Uji Phase 1 Storage Manager

Fitur mati secara default. Akun Drive dikelola operator platform. Upload dan playback tetap lewat R2. Sinkronisasi berjalan saat menghubungkan akun dan saat operator menekan tombol sinkronisasi.

## Staging terisolasi

1. Gunakan Worker staging dengan origin HTTPS tetap dan akses terbatas. Buat konfigurasi dari wrangler.example.jsonc di checkout khusus staging. Ganti nama Worker, ID dan nama DB, serta bucket MEDIA dengan resource uji terpisah sebelum build. HUB harus memakai namespace Durable Objects milik Worker uji. Hapus cron, jangan sertakan domain produksi. Jangan gunakan konfigurasi produksi untuk preview PR.
2. Terapkan migrasi 0001–0007 pada D1 uji kosong. Pastikan binding DB menunjuk ke ID staging. Gunakan data sintetis. Siapkan satu operator uji terverifikasi dengan 2FA serta pengguna kedua dari tenant lain. Catat ID operator dan tenant aktif dari sesi operator di /api/auth/me.
3. Aktifkan Google Drive API pada proyek Google uji. Siapkan OAuth Web application khusus Drive dan akun penguji di consent screen. Daftarkan redirect URI persis `https://<host-staging>/api/storage/callback`. Scope yang diminta hanya drive.file. Jangan gunakan client login aplikasi.
4. Pasang konfigurasi berikut di Worker staging melalui pengelola secret. Jangan mengirim nilai rahasia lewat chat, PR atau log. Nonaktifkan pencatatan query callback, header otorisasi, dan respons Google.

| Nama | Isi |
| --- | --- |
| ADMIN_EMAILS | Email operator uji |
| DRIVE_OPERATOR | ID pengguna dan ID tenant uji dengan format userId:tenantId |
| DRIVE_ORIGIN | Origin HTTPS staging tanpa slash akhir |
| DRIVE_CLIENT_ID | Client ID Web uji |
| DRIVE_CLIENT_SECRET | Secret client OAuth uji |
| DRIVE_KEY | Kunci AES-GCM acak 32 byte berbentuk base64url, khusus staging |

## Verifikasi sebelum persetujuan

- Jalankan pnpm test dan pnpm build. Tes otomatis memakai SQLite lokal dan respons Google simulasi.
- Buka /storage sebagai operator. Hubungkan dua akun berbeda. Cocokkan kuota, ubah label dan prioritas, jeda, lalu hubungkan ulang akun yang sama. Pastikan jumlah akun tidak bertambah.
- Cabut akses di Google, lalu sinkronkan. Periksa permintaan otorisasi ulang. Coba kembali setelah 30 detik bila terkena pembatasan.
- Uji sesi kedua, tenant berbeda, penolakan consent dan pengulangan callback. Pastikan API tidak mengirim token atau ID internal Google. Tinjau audit dan kebijakan retensi log.
- Uji regresi upload dan playback R2 di staging. Tinjauan keamanan dan persetujuan operator diperlukan sebelum rollout.
- Untuk menonaktifkan akses hapus DRIVE_OPERATOR. Cabut izin Google secara terpisah. Jangan mengganti DRIVE_KEY tanpa enkripsi ulang atau rencana otorisasi ulang seluruh akun.

## Demo antarmuka terisolasi

Jalankan `pnpm exec vite build --config demo/vite.config.ts` lalu `node demo/worker.mjs` dari root repo. Modul demo/dist/worker.mjs hanya melayani HTML, CSS dan JavaScript statis. Gunakan Worker demo terpisah tanpa binding, secret, cron atau rute produksi. Komponen StoragePanel dipakai bersama aplikasi utama. Data fiktif berada di memori tab dan direset saat reload. Tombol hubungkan dan sinkronisasi menyimulasikan hasil tanpa login Google. Demo ini tidak memvalidasi OAuth, D1 atau R2.

## Phase 2 di Worker uji

Panduan berikut berlaku untuk staging/worker.ts. Aplikasi produksi masih menggunakan jalur media R2 yang lama. Dashboard uji di /storage hanya untuk operator. Video uji tidak masuk ke galeri, playlist atau TV pelanggan.

- Gunakan staging/wrangler.example.jsonc dengan D1 dan bucket R2 privat khusus staging. Aktifkan fetch_redirect_error pada tanggal kompatibilitas 2026-11-01. Worker ini tidak membutuhkan HUB atau aset produksi.
- Setelah migrasi 0001–0007, jalankan staging/videos.sql di D1 staging. Tidak ada perubahan ke tabel media produksi. Untuk rollback, aktifkan kembali versi staging sebelumnya dan pertahankan tabel serta bucket sampai semua unggahan diperiksa.
- Gunakan secret ADMIN_EMAILS, DRIVE_OPERATOR (userId:tenantId), DRIVE_KEY dan DRIVE_CLIENT_SECRET yang ada. Pertahankan kunci saat memperbarui kode. Gunakan DRIVE_ORIGIN dan DRIVE_CLIENT_ID milik staging. Worker mengandalkan penyediaan akun operator terlebih dahulu dan pemeriksaan email Google terverifikasi. Operator dengan TOTP lokal tidak dapat menggunakan jalur login Google ini. Jangan menonaktifkan 2FA akun yang sudah ada.
- Di staging, login operator meminta openid dan email. Persetujuan terpisah untuk drive.file menghubungkan akun penyimpanan. Keduanya memakai klien OAuth khusus staging dan /api/storage/callback. Jangan merekam URL callback, cookie, respons token atau URL unggahan.
- Tanpa MEDIA, rute video tidak melayani unggahan. Dengan MEDIA, batas uji per tenant adalah 100 video dan 2 GiB, termasuk reservasi. R2 dibatasi 1 GiB secara keseluruhan untuk video yang tercatat. Batas ini tidak mencakup biaya operasi atau objek di luar dashboard.
- Setiap MP4/WebM maksimal 500 MiB. Pemeriksaan server mencakup ukuran, MIME dan penanda format awal. Belum ada transkode atau validasi codec menyeluruh. Mode otomatis memakai kuota Drive terakhir dan prioritas akun. Sinkronkan kuota setelah penghapusan atau perubahan eksternal. Bila Drive tidak tersedia sebelum data dikirim, otomatis dapat beralih ke R2. Periksa nama penyedia pada hasil unggahan.
- Transfer memakai potongan 8 MiB. Jeda selesai setelah potongan aktif dikirim. Untuk melanjutkan, pilih ulang file yang sama. Klien mencocokkan sidik jari isi dan meminta posisi dari server. Hindari memulai unggahan baru untuk file yang sama. Saat dashboard dibuka, operator memicu pembersihan paling banyak empat unggahan belum selesai yang tidak aktif selama 24 jam. Tidak ada cron. Sesi Drive yang belum menjadi file dapat kedaluwarsa di sisi penyedia. Penghapusan dari dashboard menargetkan hanya file uji yang dipilih.
- Uji satu MP4 kecil di mode Google Drive dan satu di R2. Pastikan label penyedia sesuai, putar dan geser posisi, lalu hapus video uji. Ulangi dengan file lebih dari 8 MiB untuk jeda dan lanjut. Uji kondisi akun tidak tersedia, kuota, pemutusan jaringan dan perangkat nyata sebelum memperluas akses. Tes otomatis memakai simulasi API Google. Pemeriksaan /health hanya mencakup D1.

## Phase 3 di Worker uji

Jalankan staging/player.sql di D1 staging setelah staging/videos.sql. Pertahankan semua binding Phase 2. Rollback dapat menggunakan versi Worker Phase 2 tanpa menghapus tabel atau video.

1. Buka /storage sebagai operator. Di bagian Video uji tekan + Playlist. Beri nama, tambahkan video lain bila perlu, atur urutan, lalu simpan.
2. Buka /tv pada perangkat yang dituju. Masukkan kode delapan karakter di dashboard, beri nama layar, pilih playlist dan tekan Pasangkan. Kode berlaku 10 menit dan hanya bisa dipakai sekali. Cookie khusus layar berlaku untuk pemasangan hingga 30 hari. Jangan menampilkan kode di ruang publik selama pemasangan.
3. Periksa urutan, putar ulang, suara dan layar penuh. Pemutaran dimulai tanpa suara mengikuti kebijakan browser. Gunakan tombol di layar untuk suara dan layar penuh. Di dashboard, ubah playlist lalu tekan Terapkan untuk mengganti tayangan. Pilih Hentikan tayangan atau Putuskan untuk mencabut akses.
4. Uji video Drive dan R2 bersama. Periksa koneksi terputus saat video sudah tersimpan di cache. Periksa kembali setelah layar terhubung. Pindahkan layar ke playlist lain dan periksa bahwa file lama tidak bisa diambil melalui API layar.

Batas staging adalah 50 playlist per tenant, 100 entri per playlist dan 20 layar aktif. Perubahan diperiksa setiap 20 detik. Layar hanya boleh meminta media siap yang masuk playlist saat ini. Token Google tetap di server. Untuk TV bersama, gunakan profil browser khusus dan bersihkan data situs setelah pengujian.

Cache memakai Cache Storage lokal jika tersedia dengan anggaran 128 MiB untuk kumpulan file unik aktif. Video disimpan saat pertama diputar. File yang tidak muat diputar melalui jaringan. Tanpa jaringan, halaman yang tetap terbuka dapat memutar video yang sudah tersimpan selama maksimal 15 menit sejak konfirmasi terakhir. Membuka ulang halaman tetap memerlukan internet. Saat offline, pencabutan tidak langsung diketahui oleh TV. Penutupan browser dan penghapusan data lokal merupakan tanggung jawab operator perangkat.

Uji Chromium lokal dengan dua konteks browser mencakup pemasangan, pemutaran MP4 dari R2 lokal, pengulangan offline dan penghapusan cache setelah pencabutan. Pengujian API memakai simulasi Drive. TV fisik, uji jaringan pada banyak perangkat, jadwal dan integrasi produksi masih perlu diverifikasi.

## Phase 4 di Worker uji

Terapkan staging/monitor.sql ke D1 staging setelah staging/player.sql. Dashboard menampilkan kapasitas R2 yang tercatat, pemakaian video AdCast di Drive, cadangan R2, serta peringatan kuota 80%, status akun, dan data kuota yang belum disinkronkan selama 24 jam. Biaya R2 memakai estimasi kotor US$0,0185 per GB-bulan sebagai asumsi anggaran. Pemakaian dicatat dari metadata staging dan perhitungan tidak memasukkan kuota gratis, operasi atau biaya Drive.

Di bagian Pemantauan penyimpanan, operator dapat menyalin video siap dari Drive ke R2 hingga 64 MiB per video. R2 menghitung ruang yang sedang dipesan dan ruang cadangan terhadap batas 1 GiB. Worker membaca dan menulis dalam bagian 8 MiB, lalu membaca ulang bagian R2 untuk memeriksa SHA-256 sebelum mengganti sumber. ID video tetap sama sehingga playlist meneruskan referensi yang sudah ada.

Dashboard menyimpan salinan lama dan memberi pilihan untuk kembali ke Drive atau menggunakan salinan R2 lagi. Pembersihan cadangan memerlukan tindakan tersendiri. Cadangan Drive dipindah ke Sampah. Jika pekerja terputus saat menyalin, tunggu masa penguncian tiga menit, bersihkan salinan R2 yang tertunda, lalu ulangi. Sebelum mengaktifkan ulang Worker Phase 3, kembalikan sumber setiap video yang dipindahkan ke Drive. Worker Phase 3 memakai jalur R2 asli dan tidak mengenali jalur salinan.
