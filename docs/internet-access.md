# Panduan Akses Filger dari Internet Secara Aman

Secara default, **Filger** hanya mengikat (*bind*) alamat **`127.0.0.1:8080`** (localhost). Jangan pernah membuka port HTTP polos langsung ke internet publik tanpa HTTPS! Berikut 3 cara terbaik untuk mengakses Filger dari HP/laptop di mana saja:

---

## Opsi 1 (Paling Aman & Tercepat): Tailscale Serve / Funnel

Jika **Tailscale** sudah terpasang di PC kamu, ini cara tercepat dengan sertifikat HTTPS otomatis dan **tanpa port forwarding router**:

### A. Akses Privat (Hanya Perangkat Kamu — Paling Aman!)
Cocok untuk mengakses file PC dari HP/laptop kamu sendiri di jaringan 4G/5G atau Wi-Fi publik tanpa membuka akses ke orang asing:
```powershell
tailscale serve --bg 8080
```
Tailscale akan memberikan URL HTTPS permanen seperti `https://<nama-pc>.<tailnet>.ts.net` yang hanya bisa dibuka oleh perangkat yang login ke akun Tailscale kamu.

Untuk mematikan:
```powershell
tailscale serve off
```

### B. Akses Publik Internet (Untuk Membagikan Public Share Link ke Orang Lain)
Jika kamu ingin mengirim link `/s/<token>` ke klien/teman yang tidak memakai Tailscale:
```powershell
tailscale funnel --bg 8080
```
> **Tips Keamanan**: Pastikan akun Admin memakai password kuat, gunakan fitur password + expiry pada Public Share Link, dan cek tab **Admin Console → Internet & Security**.

---

## Opsi 2: Cloudflare Tunnel (`cloudflared`) — Domain Kustom & Anti-CGNAT

Cocok jika kamu punya domain sendiri (mis. `files.domainkamu.com`) dan koneksi ISP berada di balik CGNAT:

1. Instal `cloudflared`:
   ```powershell
   winget install Cloudflare.cloudflared
   ```
2. Tes cepat (temporary HTTPS URL):
   ```powershell
   cloudflared tunnel --url http://127.0.0.1:8080
   ```
3. Atau setup tunnel permanen menggunakan template [`deploy/cloudflared-config.example.yml`](../deploy/cloudflared-config.example.yml).
4. **Upload File Multi-GB Aman**: Cloudflare membatasi 1 request HTTP sebesar 100 MB. Filger otomatis memecah upload menjadi **chunk 16 MB** yang bisa dilanjutkan (*resumable*), jadi kamu tetap bisa meng-upload file 10 GB+ dengan lancar lewat Cloudflare Tunnel!

---

## Opsi 3: Reverse Proxy HTTPS di VPS / Server (Caddy atau Nginx)

Jika dijalankan di server Linux/Windows yang memiliki IP publik:
- **Caddy (Auto-HTTPS otomatis)**: gunakan [`deploy/Caddyfile`](../deploy/Caddyfile).
- **Nginx**: gunakan [`deploy/nginx.conf`](../deploy/nginx.conf) (sudah mematikan `proxy_buffering` agar SSE & streaming ZIP lancar).

---

## Checklist Keamanan Sebelum Ekspos ke Internet

1. **Bind `127.0.0.1:8080`** di `filger.yaml` agar tidak ada yang bisa melewati HTTPS edge proxy.
2. **Daftarkan Mount Terbatas (Sandboxed)** — hindari mendaftarkan seluruh drive `C:\` secara mentah; cukup daftarkan folder kerja/media tertentu.
3. **Gunakan RBAC Per-Folder** — buat user terpisah dengan izin minimal (*read-only* atau khusus folder tertentu) untuk anggota tim/keluarga.
4. **Aktifkan Password & Expiry** saat membuat Public Share Link.
5. **Pantau Audit Logs** secara berkala di menu **Admin Console → Audit Logs**.
