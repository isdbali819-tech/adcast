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

## API staging khusus OAuth

Worker di staging/worker.ts hanya mencakup login, verifikasi 2FA, sesi dan API Storage Manager. Worker ini terpisah dari demo UI dan tidak memerlukan R2 atau HUB. Pendaftaran, upload dan billing tidak tersedia. Jangan gunakan kredensial produksi. Gunakan operator uji yang sudah diprovisikan dengan 2FA di D1 uji.

Salin staging/wrangler.example.jsonc ke staging/wrangler.jsonc yang diabaikan Git. Isi ID D1 uji dan origin HTTPS staging. Jalankan migrasi pada DB staging saja. Pastikan hasil dry run dengan `pnpm exec wrangler deploy --config staging/wrangler.jsonc --dry-run` hanya mencantumkan DB staging dan DRIVE_ORIGIN sebelum memasang secret uji. Endpoint GET /health memeriksa akses ke kedua tabel tanpa mengembalikan data pengguna. Tanpa konfigurasi lengkap API mengembalikan 503. Setelah dikonfigurasi, akses tanpa sesi ke /api/storage harus mengembalikan 401. Callback kembali ke /storage yang pada Worker khusus API mengarahkan ke daftar JSON akun terautentikasi. Dashboard dan uji regresi media memerlukan staging aplikasi lengkap.
