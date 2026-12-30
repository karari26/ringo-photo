# Ringo Photo

Ringo Photo adalah aplikasi photobooth React/Vite. Pengunjung dapat mengambil foto dengan kamera atau mengunggah empat foto, mengganti foto, memilih frame, membuat satu JPEG komposit, dan mengunduh hasilnya. Submit menyimpan empat foto sumber dan satu foto final ke bucket private Supabase beserta data formulir, lalu memicu workflow n8n untuk mengirim foto final melalui Gmail. Workflow mengirim status pengiriman kembali ke Supabase; integrasi Telegram masih belum dijalankan.

## Menjalankan lokal

1. Pertahankan file `.env` yang sudah ada. Pastikan terdapat `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY` untuk project Supabase yang sama.
2. Jalankan `npm install` jika dependency belum terpasang, lalu `npm run dev`.
3. Kamera memerlukan HTTPS atau `localhost`; unggah foto dapat digunakan tanpa izin kamera.
4. Jalankan `npm run lint` dan `npm run build` untuk pemeriksaan.

Alur kamera mengambil tepat empat foto, dengan countdown dan jeda antar foto. Kamera depan/belakang dapat diganti jika perangkat mendukung. Unggahan menerima JPG/JPEG, PNG, dan WEBP; batas setiap file sumber 8 MB dan 24 MP. Gambar dikonversi ke JPEG sebelum dirender menjadi satu photo strip. Foto dipaskan tanpa crop dan hasil final dibatasi 5 MB.

## Persiapan Supabase

Website memakai project Supabase dan bucket yang sudah ada:

- Tabel `public.photobooth_sessions`, dengan `photo_paths` bertipe `text[]`.
- Bucket Storage `ringo-photos` tetap **private**.
- Batas ukuran file bucket harus mengizinkan file JPEG hingga 5 MB.
- Variabel frontend hanya berisi URL project dan anon key. Service-role key tidak boleh ditaruh di `.env` frontend atau variabel `VITE_`.

Pastikan semua migration di `supabase/migrations` sudah diterapkan ke project, termasuk migration yang memperluas status delivery agar menerima `queued` dan `delivered` selain status lama. Jalankan `supabase db push` dari root project setelah project di-link. Jika kolom pada migration submission sudah ditambahkan manual, query tersebut aman dijalankan ulang dan juga membuat unique index untuk `final_photo_path`.

Deploy fungsi penyimpanan dari root project:

```sh
supabase link --project-ref <project-ref>
supabase functions deploy save-photobooth-submission
```

Supabase Edge Function menggunakan `SUPABASE_URL` dan `SUPABASE_SERVICE_ROLE_KEY` dari environment backend Supabase. Keduanya tidak perlu dan tidak boleh dimasukkan ke frontend. Fungsi memvalidasi form, consent, format JPEG, signature file, ukuran file/request, dan frame; menyimpan foto sumber/final di folder `submissions/<id-sesi>/` dalam bucket private; lalu menambahkan satu baris ke tabel. Foto yang gagal diproses dibersihkan bila memungkinkan.

Untuk memverifikasi submit, jalankan website, ambil atau unggah empat foto, pilih frame, isi formulir, setujui checkbox, lalu simpan. Hasil sukses hanya ditampilkan setelah fungsi mengonfirmasi data sesi tersimpan. Periksa satu baris baru di `photobooth_sessions` dan lima objek JPEG di folder sesi bucket `ringo-photos`.

## Integrasi n8n dan Gmail

Setelah foto tersimpan, Edge Function `save-photobooth-submission` mengirim final JPEG beserta detail sesi ke webhook n8n menggunakan secret Supabase:

```sh
supabase secrets set N8N_WEBHOOK_URL=YOUR_N8N_WEBHOOK_URL
supabase secrets set N8N_DELIVERY_SECRET=<secret-panjang-yang-diacak>
```

Jangan memasukkan `N8N_WEBHOOK_URL` atau `N8N_DELIVERY_SECRET` ke variabel `VITE_`. n8n dapat mengirim Gmail, lalu memperbarui status melalui action `delivery-status` pada fungsi yang sama:

```json
{
  "action": "delivery-status",
  "submissionId": "uuid-sesi",
  "status": "delivered",
  "error": null
}
```

Permintaan callback wajib memiliki header `x-n8n-secret` yang sama dengan `N8N_DELIVERY_SECRET`. Status yang diterima adalah `pending`, `queued`, `delivered`, atau `failed`.

Edge Function masih mewajibkan JWT. Callback n8n juga harus mengirim `apikey` berisi anon key project dan `Authorization: Bearer <anon-jwt>` selain `x-n8n-secret`. Jangan gunakan service-role key pada workflow n8n.

Fungsi lama `send-photo-email` tidak digunakan oleh website. Jangan anggap Gmail sudah terkirim hanya karena workflow n8n menerima webhook; tunggu callback `delivered` untuk status akhir. Telegram dan QR kuesioner dapat ditambahkan sebagai workflow n8n lanjutan.
