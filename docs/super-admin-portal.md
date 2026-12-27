# Portal super admin AdCast

Portal platform memakai `/admin/masuk` dan `/admin`. Operator masuk dengan akun yang tercantum dalam `ADMIN_EMAILS`, kata sandi, serta kode autentikator jika verifikasi dua langkah aktif. Sesi platform terpisah dari sesi tenant dan tidak memiliki tenant aktif.

## Tahapan

| Tahap | Hasil | Kriteria penerimaan |
| --- | --- | --- |
| 1. Fondasi | Login khusus, 2FA mengikuti pengaturan akun, dan dashboard platform baca-saja | Cookie admin dan tenant tidak saling memberi akses. Server memeriksa daftar admin pada setiap permintaan. Dashboard menampilkan tenant, pembayaran menunggu verifikasi, dan pemakaian penyimpanan berdasarkan catatan media. |
| 2. Tenant dan pembayaran | Daftar tenant, detail per tenant, perubahan kuota, dan verifikasi pembayaran di portal | Perubahan memakai aturan kuota dan pembayaran yang sudah berlaku. Catatan audit menyimpan pelaku, waktu, tenant sasaran, dan perubahan yang terjadi. |
| 3. Storage Manager | Rekap per penyedia, kesehatan koneksi, penetapan Drive, dan daftar lokasi media | Operator bisa melihat sumber tayang dan salinan R2 per video. Pemakaian kuota Google yang dilaporkan provider dibedakan dari ukuran file media AdCast. |
| 4. Operasional | Antrean Perlu perhatian, riwayat tindakan, dan peluncuran bertahap | Operator bisa mengikuti tautan dari masalah ke tindakan yang sesuai. Akses platform dari dashboard tenant lama baru dihentikan setelah fitur penggantinya lulus uji. |

## Angka penyimpanan

Kuota logis menghitung ukuran video satu kali. Untuk ringkasan per penyedia, satu video bisa berkontribusi pada R2 dan Drive sekaligus apabila memiliki cadangan. Ringkasan berbasis database media tidak mencakup thumbnail, logo, file yatim, atau penggunaan penyedia di luar AdCast. Verifikasi pemakaian fisik aktual melalui inventaris penyedia saat Storage Manager lengkap.

## Peluncuran

Jalankan migrasi sesi platform di QA dan uji login dengan akun yang mempunyai kata sandi, dengan dan tanpa 2FA aktif. Verifikasi login tenant dan admin secara bersamaan, logout masing-masing, pencabutan akses, dan respons lintas tenant. Jalankan migrasi sebelum Worker baru menerima trafik. Dashboard tenant dan akses admin lama tetap tersedia selama tahap transisi.


## Status implementasi

Tahap 2 menambahkan halaman Tenant dan Pembayaran pada portal. Detail tenant menampilkan paket, kuota, layar, sepuluh pembayaran terbaru, dan riwayat keputusan pembayaran serta perubahan kuota. Kuota khusus dan keputusan pembayaran dicatat pada tenant sasaran dengan identitas operator. Portal menggunakan aturan pembayaran yang sama dengan alur sebelumnya.

Tahap 3 menambahkan Storage Manager di `/admin/penyimpanan`. Portal menampilkan volume media per penyedia, status Drive terkelola, kuota yang terakhir dilaporkan Google, dan jumlah tenant yang ditetapkan per akun. Detail tenant menampilkan sumber tayang berdasarkan catatan media dan indikator salinan R2. Penetapan Drive untuk unggahan baru hanya menerima akun terkelola aktif. Perubahan dicatat pada tenant sasaran. Alur sambung dan sambung ulang OAuth masih memakai Storage Manager yang sudah tersedia.

Tahap 4 menambahkan Perlu Perhatian dan Riwayat Tindakan. Antrean menautkan pembayaran tertunda, Drive terkelola yang perlu disambungkan ulang, dan tenant yang mencapai atau melampaui kuota. Riwayat lintas tenant menampilkan waktu dan pelaku untuk perubahan kuota, penetapan Drive, dan keputusan pembayaran. Integrasi dengan rilis aktif serta validasi QA masih diperlukan sebelum transisi akses admin.

## Perpanjangan paket tenant

- Menu Paket memberi tenant pilihan durasi 1, 3, 6, atau 12 bulan. Harga 3 dan 6 bulan mengikuti tarif bulanan; paket 12 bulan tetap memakai harga sepuluh bulan yang sudah berlaku.
- Perpanjangan paket yang sama menambahkan masa baru dari tanggal berakhir yang sudah ada, sehingga pembayaran lebih awal tidak menghilangkan sisa masa aktif. Pergantian tier tetap memakai perhitungan nilai sisa yang sudah ada.
- Menu Paket menampilkan pengingat saat masa aktif tersisa maksimal 30 hari. Badge pengingat muncul di menu Paket desktop dan menu Lainnya mobile; setelah masa aktif berakhir, status “Lewat” dan CTA aktivasi tetap terlihat.
- Ringkasan akun menyimpan tanggal akhir paket terakhir agar tenant dengan paket yang baru kedaluwarsa tetap mendapat pengingat untuk berlangganan kembali.
- Tidak perlu migrasi database karena tabel orders sudah menyimpan jumlah bulan dan lama layanan dalam hari.
- Validasi lokal: 11 file test / 91 test lulus dan `npm run build` lulus.
- Deployment Worker aplikasi QA `adcast-main-qa` berhasil; deployment ID `95f0aa27-4e3d-4bfd-9d51-0b783363cee8`, version ID `a30367e0-dde0-4d08-b5d7-5ec5cd8c5ac5`. Halaman aplikasi QA dan bundle menu Paket merespons HTTP 200; opsi 1/3/6/12 bulan terverifikasi live. Production tidak disentuh.

## Paket, promo, dan invoice

- Portal Super Admin menyediakan menu Paket & harga untuk mengatur harga bulanan, kuota layar/cabang/pengguna/video/playlist/jadwal, penyimpanan, branding, masa statistik, dan status penjualan paket Pro/Bisnis.
- Menu Promo membuat kode diskon persentase atau nominal, jadwal berlaku, batas penggunaan, serta pembatasan paket. Kode promo diterapkan pada pesanan tenant, diskon disimpan bersama pesanan, dan penghitungannya bertambah ketika pembayaran dikonfirmasi.
- Setiap pesanan lunas mendapatkan nomor invoice otomatis. Pengguna dapat melihat dan mencetak invoice dari menu Invoice; Super Admin dapat melihat invoice lintas tenant. Invoice lama diberi nomor saat migrasi.
- Riwayat tindakan platform mencatat perubahan katalog paket dan status/pembuatan promo.
- Migrasi `0014_platform_catalog_billing.sql` menambahkan katalog dan promo pada database QA saja. Perubahan harga hanya memengaruhi pembelian baru; status masa aktif tenant yang sudah ada tidak diubah.
- Worker Super Admin QA aktif pada version `f8302205be7546e9a2df305989203b05`. Pengunggahan aset memakai MIME per file (`text/javascript`, `text/css`, dan tipe sesuai aset); halaman `/admin/masuk` diverifikasi tampil normal di browser QA setelah upload ulang.
