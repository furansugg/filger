<p align="center">
  <img src="frontend/public/icon.svg" width="76" height="76" alt="Filger Logo" />
</p>

<h1 align="center">Filger</h1>

<p align="center">
  <strong>Self-Hosted, Sandboxed, Internet-Accessible OS-Style Web File Manager</strong><br />
  Single cross-platform Go binary · Embedded React 19 + TypeScript PWA · Adaptive HLS Video Streaming · Pure-Go SQLite
</p>

<p align="center">
  <a href="https://go.dev/"><img src="https://img.shields.io/badge/Go-1.26+-00ADD8?style=flat-square&logo=go&logoColor=white" alt="Go 1.26+" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19%20%2B%20TypeScript-61DAFB?style=flat-square&logo=react&logoColor=111827" alt="React 19 + TypeScript" /></a>
  <a href="https://www.sqlite.org/"><img src="https://img.shields.io/badge/SQLite-Pure--Go%20(CGO__ENABLED%3D0)-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="Pure-Go SQLite" /></a>
  <a href="https://ffmpeg.org/"><img src="https://img.shields.io/badge/Video-Adaptive%20HLS%20%2B%20Trickplay-007808?style=flat-square&logo=ffmpeg&logoColor=white" alt="FFmpeg HLS" /></a>
  <img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20Linux%20%7C%20macOS-4B5563?style=flat-square" alt="Cross-Platform" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-3B82F6?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="#key-features">Features</a> •
  <a href="#screenshots">Screenshots</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#adaptive-video-streaming">Video Engine</a> •
  <a href="#security-model">Security</a> •
  <a href="#quick-start">Quick Start</a> •
  <a href="#exposing-to-the-internet">Internet Access</a> •
  <a href="#configuration">Configuration</a> •
  <a href="#api-overview">API</a>
</p>

<p align="center">
  <img src="docs/images/explorer-dark.png" alt="Filger Desktop Explorer (Dark Mode)" width="100%" />
</p>

---

## Overview

**Filger** turns your computer, homelab, or Linux VPS into a private, browser-accessible operating system file explorer—combining the familiarity of **Windows Explorer / macOS Finder** on desktop with a **touch-first Mobile Responsive PWA** on smartphones and tablets.

Built from the ground up for **safe exposure over the public internet**, Filger compiles into a **single zero-CGO executable** (`CGO_ENABLED=0`) with the entire React frontend embedded via `go:embed` and an embedded pure-Go SQLite (`WAL` mode) database. Drop one binary on Windows, Linux (`amd64`/`arm64`), or macOS, bind it to `127.0.0.1`, put Tailscale / Cloudflare Tunnel / Caddy in front of it, and manage your files securely from anywhere.

---

## Key Features

### Sandboxed OS-Style File Explorer
- **Multi-Root Virtual Mounts**: Register explicit host directories as named virtual mounts (e.g., `Media`, `Projects`, `Documents`) with optional read-only flags—never exposing the rest of the OS filesystem.
- **Desktop OS Interactions**: List & Grid views, breadcrumb address bar, multi-select (`Ctrl`/`Shift`), drag-and-drop file & folder upload, clipboard (`Copy` / `Cut` / `Paste` including cross-drive moves), inline rename, folder/file creation, instant recursive search (`Ctrl+K`), and Inspector detail panel.
- **Resumable 16 MB Chunked Uploads**: Uploads large files reliably over unstable mobile networks and stays safely below Cloudflare Tunnel's 100 MB per-request body limit.
- **Archive Preview, Streaming ZIP & Multi-Format Extract**: Browse inside `.zip`, `.rar` (RAR4/RAR5 + password), `.7z`, `.tar`, `.tar.gz`, `.tar.bz2`, and `.tar.xz` archives directly in the browser (folder navigation, search, inline file preview, and single-file download without full extraction), stream multi-file selections as zero-temp-file ZIP downloads, and extract archives with Zip Slip & Archive Bomb protection.
- **Recycle Bin (Soft Delete & Restore)**: Move items to an isolated Recycle Bin with original path metadata, one-click restore, individual purge, or empty-trash actions.
- **Server-Side Remote Downloader (Direct HTTP, DASH/HLS & Media Sites)**: Download remote files and adaptive media streams directly on the server into your sandboxed Filger folders—no need to download to your device and re-upload:
  - **Direct HTTP/HTTPS (Pure-Go)**: Zero dependencies, supports **Pause/Resume (`HTTP Range 206`)**, custom HTTP headers (`Referer`, `Cookie`, `User-Agent`, `Authorization`), auto-filename detection, conflict auto-rename, and batch queueing (up to 25 URLs).
  - **DASH (`.mpd`) & HLS (`.m3u8`) Streams**: Automatically downloads and merges video + audio into browser-ready `.mp4` (`-movflags +faststart`, zero video re-encode CPU with FFmpeg `-c copy`, or 8× parallel fragment downloads via `yt-dlp -N 8` when installed).
  - **Media Sites (`yt-dlp` 1-Click Managed Installer) & Auto Subtitle Detection**: Auto-detects `yt-dlp` from `data/bin` or `PATH`, or lets admins install/update the official standalone zero-Python `yt-dlp` binary directly from the UI with automatic **SHA-256 verification** (`SHA2-256SUMS`) and hot-reload (no restart required). Pasting a URL automatically probes available subtitles (`.ass`/`.ssa`/`.srt`/`.vtt` from `yt-dlp`, HLS `.m3u8` / DASH `.mpd` manifests, or sibling direct URLs) plus an optional external subtitle URL, downloading and renaming them to match the saved video basename automatically.
  - **Dedicated Downloads View & Live SSE Progress**: Manage queue/history from the Sidebar **Downloads** page or trigger **Download URL** directly from the Explorer Toolbar pre-targeted to your open folder, with live speed/ETA in the floating **Transfers & Jobs Drawer** and 1-click **Open in Explorer**.
  - **Browser Extension — Media Grabber (Chrome / Edge / Brave / Firefox)**: Embedded directly inside the Filger binary (`Downloads → Browser Extension`) for 1-click `.zip` download + **Personal API Token (`flg_...`)** Quick-Connect setup. Automatically sniffs HLS (`.m3u8`), DASH (`.mpd`), MP4/MKV/WebM videos, and `.ass`/`.ssa`/`.vtt`/`.srt` subtitles on any active tab, forwards `Referer`/`Origin`/`User-Agent` (and optional `Cookie`) headers to avoid `403`, auto-pairs detected subtitles with the video, provides a live Queue tab, right-click context menus, and an optional Shadow-DOM floating grabber pill over hovered video players.
  - **Built-in Interactive VPS Browser (Pure-Go CDP + Media Sniffer)**: Launch an on-demand headless Chromium/Chrome/Edge viewport right inside Filger (`Downloads → VPS Browser`, zero Docker/VNC, 0 MB RAM when idle, auto-closes after 5 min idle). Click Play, scroll, type, and block popup ad tabs directly inside the interactive screen while Filger sniffs cross-origin `<iframe>` HLS/DASH/MP4 streams and `.ass`/`.vtt` subtitles signed for your **VPS's own IP** (solving IP-locked `secure_link` tokens and custom JS embeds so 100% of downloading runs on VPS bandwidth) with strict CDP `Document` SSRF guards.
- **Live Background Jobs**: Track long-running compress/extract and remote download operations in real time via Server-Sent Events (`/api/v1/events`).

### Adaptive Multi-Resolution Video Player
- **Zero-Upscaling Quality Ladder**: Automatically probes source files via `ffprobe` and offers `Original` plus strictly lower resolution tiers (e.g., a `1080p` video exposes `Original (1080p)`, `720p`, `480p`, and `360p`).
- **Smart Direct Play vs. Remux vs. HLS Transcode**:
  - Browser-native `.mp4` / `.webm` streams use **0% CPU Direct Play** (`HTTP Range 206`).
  - Non-native containers with H.264 video (such as `.mkv`) use **Smart Remux** (`-c:v copy` into HLS) for near-zero CPU overhead.
  - Downscaled tiers stream on-demand via 2-second HLS segments (`hls.js`) with playlist pre-warming, fast input seeking (`-ss`), instant worker cancellation on quality switch/close, and seamless timestamp preservation.
- **Automatic GPU Hardware Acceleration**: Probes available encoders at startup in priority order (`h264_nvenc` → `h264_qsv` → `h264_amf` → `h264_vaapi` → `h264_videotoolbox` → `libx264 superfast+zerolatency` fallback), with concurrent transcode semaphores and automatic idle worker + LRU cache cleanup.
- **16:9 Timeline Hover & Touch Thumbnail Preview (Trickplay)**: Generates cached `10×10` JPEG sprite sheets (`160×90` frames) using single-threaded keyframe-only decoding (`-skip_frame nokey`) for instant, 0 ms timeline scrubbing previews without competing with video playback.
- **Sidecar Subtitles (`.ass` / `.ssa` / `.srt` / `.vtt`)**: Automatically discovers adjacent `.ass`, `.ssa`, `.srt`, and `.vtt` subtitle tracks (including UTF-8 and UTF-16 BOM encoding). Renders full styled `.ass`/`.ssa` subtitles (colors, outlines, shadows, top/bottom typesetting & positioning via `assjs`) directly over the video with 1-click **Styled / Simple VTT** switching and automatic pure-Go WebVTT fallback.
- **Mobile Smart Auto**: Defaults mobile or constrained connections to `480p` / `360p` to save cellular bandwidth while allowing instant switching at any time.

### Integrated CodeMirror 6 Editor & Previews
- **Built-in Code & Config Editor**: Edit source code, Markdown, JSON, YAML, HTML, CSS, Python, JavaScript/TypeScript, and plain text directly in the browser with syntax highlighting, line numbers, `Ctrl+S` save, and **ETag optimistic locking** to prevent accidental overwrites.
- **Rich File Previews**: Instant Lightbox image viewer with cached JPEG thumbnails, HTML5 audio player, embedded PDF viewer, interactive multi-format Archive Viewer (`.zip`/`.rar`/`.7z`/`.tar.gz`), and adaptive video modal.

### Multi-User RBAC, Public Sharing & Audit Trail
- **Role-Based Access Control**: Create `admin` and `user` accounts with Argon2id password hashing and per-mount, per-subfolder permissions (`read`, `write`, `delete`, `share`) resolved via **longest-prefix matching**.
- **Public Share Links**: Share individual files or entire folders publicly with optional password protection, expiration timestamp, download count cap, and full access to adaptive HLS video streaming & ZIP download.
- **Audit Logging & Network Readiness**: Track logins, file operations, share creations, and admin changes in SQLite, paired with an Admin Console displaying FFmpeg/GPU status and a 5-point internet exposure checklist.

### Desktop & Mobile Responsive PWA
- **Dark & Light Themes**: Carefully tuned Slate Dark and Crisp Light themes with persistent user preference.
- **Mobile-First Adaptation**: Installable PWA (`manifest.webmanifest`) featuring a fixed **Bottom Tab Bar**, **Slide-Over Mount Drawer**, **Touch Action Sheets**, and **Quality Selection Bottom Sheets** verified down to `390×844` with zero horizontal overflow.

---

## Screenshots

### Desktop Explorer — Dark Mode (List) & Light Mode (Grid)

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/explorer-dark.png" alt="Desktop Explorer Dark Mode" />
      <p align="center"><sub>Desktop Explorer — Dark Mode List View with Sidebar, Breadcrumb & Inspector</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/explorer-light.png" alt="Desktop Explorer Light Mode" />
      <p align="center"><sub>Desktop Explorer — Light Mode Grid View with Media Thumbnails</sub></p>
    </td>
  </tr>
</table>

### Adaptive Video Player (HLS Transcode + 16:9 Trickplay Hover Preview)

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/video-player-live.png" alt="Live Verified Adaptive Video Player" />
      <p align="center"><sub>Live E2E Capture — 1080p source streaming at 480p via Intel QSV HLS with live 16:9 hover preview box</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/video-player-ui.png" alt="Video Player UI & Quality Selector" />
      <p align="center"><sub>Multi-Resolution Quality Menu, Smart Auto & Sidecar Subtitle Controls</sub></p>
    </td>
  </tr>
</table>

### CodeMirror 6 Editor & Public Share Portal

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/code-editor.png" alt="CodeMirror 6 Code Editor" />
      <p align="center"><sub>Integrated CodeMirror 6 Editor with Syntax Highlighting & Optimistic Locking</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/public-share.png" alt="Public Share Portal" />
      <p align="center"><sub>Public Share Portal — Password/Expiry Guarded File & Folder Sharing</sub></p>
    </td>
  </tr>
</table>

### Admin Console & Mobile Responsive PWA

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/admin-console.png" alt="Admin Console" />
      <p align="center"><sub>Admin Console — Virtual Mounts, Subfolder RBAC, Audit Logs & FFmpeg/Network Status</sub></p>
    </td>
    <td width="50%">
      <img src="docs/images/mobile-ui.png" alt="Mobile Responsive PWA" />
      <p align="center"><sub>Mobile Responsive PWA (390×844) — Bottom Navigation, Action Sheet & Quality Picker</sub></p>
    </td>
  </tr>
</table>

---

## Architecture

```mermaid
flowchart TB
    subgraph Client["Client (Desktop Browser & Mobile PWA)"]
        UI["React 19 + TypeScript + Tailwind CSS v4<br/>CodeMirror 6 • hls.js • Zustand • TanStack Query"]
    end

    subgraph Edge["Secure Internet Edge (Choose One)"]
        TS["Tailscale Serve / Funnel<br/>(Zero Port Forwarding)"]
        CF["Cloudflare Tunnel<br/>(cloudflared)"]
        RP["Caddy / Nginx Reverse Proxy<br/>(Auto HTTPS / TLS)"]
    end

    subgraph Binary["Filger Single Go Binary (CGO_ENABLED=0, bound to 127.0.0.1:8080)"]
        HTTP["Chi HTTP Router + Security Middleware<br/>Argon2id • HttpOnly Sessions • Double-Submit CSRF • Rate Limiter"]
        SPA["Embedded Frontend Assets<br/>(go:embed web/dist)"]
        VFS["Sandboxed Multi-Root VFS<br/>Symlink & Traversal Guard • 16 MB Chunked Upload • ZIP Stream"]
        MEDIA["Adaptive Media Engine<br/>ffprobe • Smart Remux • On-Demand HLS • 10x10 Trickplay • SRT→VTT"]
        DB[("Pure-Go SQLite (WAL)<br/>Users • Mounts • RBAC • Sessions • Shares • Trash • Audit")]
    end

    subgraph Host["Host OS Storage & Acceleration"]
        MOUNTS["Registered Mount Roots<br/>(Windows Drives / Linux Paths)"]
        GPU["FFmpeg + Optional GPU<br/>(NVENC / QSV / AMF / libx264)"]
    end

    UI <-->|"HTTPS (JSON / Range / HLS / SSE)"| Edge
    Edge <-->|"HTTP (Localhost)"| HTTP
    HTTP --> SPA
    HTTP --> VFS
    HTTP --> MEDIA
    HTTP --> DB
    VFS <--> MOUNTS
    MEDIA <--> GPU
    MEDIA --> MOUNTS
```

---

## Adaptive Video Streaming

When a user opens a video, Filger inspects the media stream via `ffprobe` (cached by file size + modification time) and computes an optimal quality ladder without ever upscaling:

| Tier ID | Target Resolution | Video Bitrate | Audio Bitrate | Streaming Mode |
| :--- | :--- | :---: | :---: | :--- |
| `original` | Source resolution | Native | Native | **Direct Play** (`.mp4`/`.webm` H.264/VP8/VP9/AV1) · **Smart Remux** (`.mkv` H.264 copy) · **HLS Transcode** (fallback) |
| `1080p` | `1920×1080` | `4500 kbps` | `192 kbps` | On-demand HLS (`2s` MPEG-TS segments) — offered when source > `1080p` |
| `720p` | `1280×720` | `2500 kbps` | `128 kbps` | On-demand HLS (`2s` MPEG-TS segments) — offered when source > `720p` |
| `480p` | `854×480` | `1200 kbps` | `128 kbps` | On-demand HLS (`2s` MPEG-TS segments) — offered when source > `480p` |
| `360p` | `640×360` | `600 kbps` | `96 kbps` | On-demand HLS (`2s` MPEG-TS segments) — offered when source > `360p` |

> **Graceful Degradation:** If `ffmpeg` / `ffprobe` are not installed on the host, Filger continues to work normally and streams videos using native HTTP Range Direct Play.

---

## Security Model

Filger is engineered for hostile internet environments with defense-in-depth defaults:

| Threat Vector | Mitigation Implemented in Filger |
| :--- | :--- |
| **Path Traversal & Symlink Escape** | Every virtual path is canonicalized, evaluated with `filepath.EvalSymlinks` (including parent directories for not-yet-created targets), and verified to remain strictly inside the registered mount root. |
| **Windows Filesystem Traps** | Blocks NTFS Alternate Data Streams (`file.txt:stream`), reserved DOS device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`), trailing dots/spaces, and control characters. |
| **Zip Slip & Zip Bomb** | Rejects absolute paths, `..` segments, and symlinks inside archives; enforces strict caps on total uncompressed extraction size (`max_extract_size_mb`) and extracted file count (`max_extract_files`). |
| **SSRF & Playlist LFI (Remote Downloader)** | Enforces `http`/`https` only, rejects embedded URL credentials, blocks loopback/RFC1918/CGNAT/link-local/cloud metadata (`169.254.169.254`) on every DNS resolution, TCP dial (anti DNS-rebinding), and HTTP redirect hop (`allow_private_ips: false`), strips cross-origin auth/cookie headers, and locks FFmpeg to `-protocol_whitelist https,http,tcp,tls,crypto`. |
| **Credential Stuffing & Brute Force** | Passwords hashed with **Argon2id**; per-IP token-bucket rate limiters protect `/api/v1/auth/login` (default `5/min`) and `/api/v1/public/shares/{token}/unlock` (default `10/min`). |
| **Session Hijacking & CSRF** | Opaque revocable sessions stored in SQLite (`HttpOnly`, `SameSite=Lax`, auto-`Secure` over HTTPS/proxied TLS) paired with **Double-Submit CSRF** tokens (`X-CSRF-Token`) on every mutating request. |
| **IP Spoofing Behind Proxies** | `X-Forwarded-For`, `X-Forwarded-Proto`, and `CF-Connecting-IP` headers are honored **only** when the peer IP matches `server.trusted_proxies`. |
| **Accidental LAN/WAN Exposure** | Defaults to `127.0.0.1:8080` so Filger is never directly exposed on `0.0.0.0` without explicit opt-in. Hardened security headers (`CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`) are sent on every response. |

---

## Quick Start

### Prerequisites

| Dependency | Version | Purpose |
| :--- | :--- | :--- |
| **Go** | `1.26+` | Building the backend single binary |
| **Bun** *(or Node.js)* | `1.1+` *(or Node `20+`)* | Building the React + TypeScript frontend |
| **FFmpeg & FFprobe** *(optional)* | Any modern build | Adaptive multi-res HLS video transcoding, thumbnails, Trickplay previews & DASH/HLS stream downloads |
| **yt-dlp** *(optional)* | Latest release | Media site downloads (YouTube, TikTok, IG, X, etc.) & multi-fragment DASH/HLS downloads |

---

### Option 1 — Build from Source (Linux / macOS)

```bash
git clone https://github.com/furansugg/filger.git
cd filger

# 1. Build the React frontend into web/dist (embedded into the Go binary)
cd frontend
bun install        # or: npm ci
bun run build      # or: npm run build
cd ..

# 2. Compile a standalone static binary (zero CGO / zero shared libs)
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o dist/filger ./cmd/filger

# 3. Start Filger (localhost-only by default)
./dist/filger --host 127.0.0.1 --port 8080
```

> **Optional FFmpeg & yt-dlp installation on Linux:**
> - **Debian / Ubuntu:** `sudo apt update && sudo apt install -y ffmpeg yt-dlp` *(or latest `yt-dlp` via `pipx install yt-dlp`)*
> - **Arch Linux:** `sudo pacman -S ffmpeg yt-dlp`
> - **Fedora / RHEL:** `sudo dnf install ffmpeg yt-dlp`
> - **macOS:** `brew install ffmpeg yt-dlp`

---

### Option 2 — Build from Source (Windows PowerShell)

```powershell
git clone https://github.com/furansugg/filger.git
cd filger

# Install frontend dependencies once
Push-Location frontend; bun install; Pop-Location

# Build embedded frontend + Windows single binary (dist\filger.exe)
.\scripts\build.ps1

# Run Filger
.\dist\filger.exe --host 127.0.0.1 --port 8080
```

**Cross-compiling Linux or macOS binaries from Windows:**

```powershell
# Linux x86_64 (VPS / homelab)
.\scripts\build.ps1 -Target linux -Arch amd64 -SkipFrontend

# Linux ARM64 (Raspberry Pi / Oracle Cloud ARM / AWS Graviton)
.\scripts\build.ps1 -Target linux -Arch arm64 -SkipFrontend

# macOS Apple Silicon
.\scripts\build.ps1 -Target darwin -Arch arm64 -SkipFrontend
```

---

### First-Time Setup

1. Open **`http://127.0.0.1:8080`** in your browser.
2. Complete the **Initial Setup Wizard** to create the first administrator account.
3. Open the **Admin Console → Mounts** tab and register one or more host folders you want to expose through Filger.
4. *(Optional)* Create additional users and assign granular per-subfolder permissions in **Admin Console → Users & RBAC**.

---

### Running as a Linux `systemd` Service

A hardened `systemd` unit file is provided at [`deploy/filger.service`](deploy/filger.service):

```bash
# Install binary and example configuration
sudo install -m 0755 dist/filger /usr/local/bin/filger
sudo mkdir -p /etc/filger /var/lib/filger/data
sudo cp deploy/filger.example.yaml /etc/filger/filger.yaml

# Create dedicated system user
sudo useradd --system --home-dir /var/lib/filger --shell /usr/sbin/nologin filger
sudo chown -R filger:filger /var/lib/filger

# Edit /etc/filger/filger.yaml and adjust ReadWritePaths in filger.service for your mount folders
sudo cp deploy/filger.service /etc/systemd/system/filger.service
sudo systemctl daemon-reload
sudo systemctl enable --now filger
sudo systemctl status filger
```

---

## Exposing to the Internet

Never expose raw HTTP directly to the public internet. Filger ships with ready-to-use deployment templates and a full step-by-step guide in **[`docs/internet-access.md`](docs/internet-access.md)**:

| Method | Port Forwarding Needed? | Public Share Links? | Included Config | Best For |
| :--- | :---: | :---: | :--- | :--- |
| **Tailscale Serve** | No | Tailnet only | CLI one-liner | Private personal / team access over WireGuard VPN |
| **Tailscale Funnel** | No | Yes | CLI one-liner | Zero-config public HTTPS without buying a domain |
| **Cloudflare Tunnel** | No | Yes | [`deploy/cloudflared-config.example.yml`](deploy/cloudflared-config.example.yml) | Custom domain behind CGNAT / home ISP (works seamlessly with 16 MB chunks) |
| **Caddy Reverse Proxy** | Yes (`80`/`443`) | Yes | [`deploy/Caddyfile`](deploy/Caddyfile) | VPS with automatic Let's Encrypt HTTPS |
| **Nginx Reverse Proxy** | Yes (`80`/`443`) | Yes | [`deploy/nginx.conf`](deploy/nginx.conf) | Existing Nginx servers (streaming + SSE buffering disabled) |

---

## Configuration

Configuration values are loaded in priority order: **CLI Flags > Environment Variables > `filger.yaml` > Built-in Defaults**.

### CLI Flags

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--config` | `filger.yaml` | Path to YAML configuration file (optional; defaults apply if missing) |
| `--host` | `127.0.0.1` | Override bind host (`127.0.0.1` recommended behind reverse proxy/tunnel) |
| `--port` | `8080` | Override HTTP/HTTPS listening port |
| `--data-dir` | `./data` | Override directory for SQLite DB, upload chunks, Recycle Bin & media caches |
| `--version` | `false` | Print version string and exit |

### Environment Variables

| Variable | Example | Description |
| :--- | :--- | :--- |
| `FILGER_HOST` | `127.0.0.1` | Bind host address |
| `FILGER_PORT` | `8080` | Bind port number (`1–65535`) |
| `FILGER_BASE_URL` | `https://files.example.com` | Canonical HTTPS base URL for UI hints |
| `FILGER_TRUSTED_PROXIES` | `127.0.0.1,::1,10.0.0.0/8` | Comma-separated trusted proxy IPs or CIDRs |
| `FILGER_DATA_DIR` | `/var/lib/filger/data` | Persistent data & cache directory |
| `FILGER_TRANSCODE_ENABLED` | `true` | Enable/disable FFmpeg HLS transcoding |
| `FILGER_HWACCEL` | `auto` | Encoder selection: `auto`, `nvenc`, `qsv`, `amf`, `vaapi`, `videotoolbox`, or `none` |
| `FILGER_FFMPEG_PATH` | `/usr/bin/ffmpeg` | Explicit path to `ffmpeg` binary |
| `FILGER_FFPROBE_PATH` | `/usr/bin/ffprobe` | Explicit path to `ffprobe` binary |
| `FILGER_YTDLP_PATH` | `/usr/bin/yt-dlp` | Explicit path to `yt-dlp` binary (auto-detects `<dataDir>/bin/yt-dlp` or `PATH` if empty) |
| `FILGER_DOWNLOAD_MAX_CONCURRENT` | `3` | Maximum concurrent server-side remote download workers |
| `FILGER_DOWNLOAD_CONCURRENT_FRAGMENTS` | `8` | Parallel fragment threads (`1–16`) for `yt-dlp` DASH/HLS downloads |
| `FILGER_DOWNLOAD_ALLOW_PRIVATE_IPS` | `false` | Allow downloading from private/LAN IPs (keep `false` on internet VPS) |

<details>
<summary><strong>Full <code>filger.yaml</code> Configuration Reference</strong> (click to expand)</summary>

See [`deploy/filger.example.yaml`](deploy/filger.example.yaml):

```yaml
server:
  host: "127.0.0.1"
  port: 8080
  base_url: ""
  trusted_proxies:
    - "127.0.0.1"
    - "::1"
  tls_cert: ""
  tls_key: ""

security:
  session_ttl_hours: 168         # 7 days
  login_rate_limit_per_min: 5    # Brute-force guard on /api/v1/auth/login
  share_rate_limit_per_min: 10   # Brute-force guard on share link unlock

storage:
  data_dir: "./data"
  max_upload_chunk_mb: 32        # Frontend sends 16 MB chunks
  max_editable_text_mb: 10
  max_extract_size_mb: 65536     # 64 GB anti Zip-Bomb cap (-1 = unlimited; env: FILGER_MAX_EXTRACT_SIZE_MB)
  max_extract_files: 100000      # -1 = unlimited (env: FILGER_MAX_EXTRACT_FILES)
  trash_retention_days: 30

media:
  transcode_enabled: true
  ffmpeg_path: ""                # Empty = auto-detect from PATH
  ffprobe_path: ""               # Empty = auto-detect from PATH
  hwaccel: "auto"                # auto | nvenc | qsv | amf | vaapi | videotoolbox | none
  sidecar_subtitles: true
  trickplay_enabled: true
  max_concurrent_transcodes: 2
  transcode_cache_max_mb: 1024
  transcode_idle_timeout_sec: 30

downloader:
  enabled: true
  ytdlp_path: ""                 # Empty = auto-detect data_dir/bin/yt-dlp or PATH
  max_concurrent: 3
  max_file_size_mb: 10240        # 10 GB max per file (0 = unlimited)
  allow_private_ips: false       # Strict SSRF guard (keep false on VPS)
  concurrent_fragments: 8        # Parallel fragments (1-16) for yt-dlp DASH/HLS

logging:
  level: "info"
```

</details>

---

## Keyboard Shortcuts

### File Explorer

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` / `Cmd+K` | Open global Quick Search modal |
| `Ctrl+A` / `Cmd+A` | Select all items in current directory |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | Copy / Cut / Paste selected items |
| `F2` | Rename selected file or folder |
| `Delete` / `Shift+Delete` | Move to Recycle Bin / Permanently delete |
| `Space` | Quick preview selected file |
| `Enter` | Open selected folder or preview file |
| `Backspace` | Navigate to parent directory |
| `Esc` | Clear selection |

### Adaptive Video Player

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `←` / `→` | Seek backward / forward `5` seconds |
| `F` | Toggle Fullscreen |
| `M` | Toggle Mute |
| `Q` | Toggle Resolution / Quality menu |
| `C` | Toggle Sidecar Subtitles (`CC`) |

---

## API Overview

Filger exposes a clean JSON + streaming REST API under `/api/v1`. All mutating authenticated requests require a valid session cookie and `X-CSRF-Token` header.

<details>
<summary><strong>View Complete REST API Endpoints</strong> (click to expand)</summary>

| Domain | Endpoints |
| :--- | :--- |
| **Health & Auth** | `GET /api/v1/health` · `GET /api/v1/auth/setup-status` · `POST /api/v1/auth/setup` · `POST /api/v1/auth/login` · `POST /api/v1/auth/logout` · `POST /api/v1/auth/logout-all` · `GET /api/v1/auth/me` · `PUT /api/v1/auth/password` |
| **Mounts & Filesystem** | `GET /api/v1/mounts` · `GET /api/v1/fs/list` · `GET /api/v1/fs/tree` · `GET /api/v1/fs/stat` · `GET /api/v1/fs/search` · `GET /api/v1/fs/raw` · `GET /api/v1/fs/thumb` · `GET/PUT /api/v1/fs/text` · `POST /api/v1/fs/{mkdir,touch,rename,copy,move,download-zip}` |
| **Chunked Uploads** | `POST /api/v1/fs/upload` · `POST /api/v1/fs/upload/init` · `PATCH /api/v1/fs/upload/{id}` · `POST /api/v1/fs/upload/{id}/complete` · `DELETE /api/v1/fs/upload/{id}` |
| **Adaptive Video** | `GET /api/v1/media/video/info` · `GET /api/v1/media/video/trickplay` · `GET /api/v1/media/video/trickplay/{key}/sprite.jpg` · `GET /api/v1/media/video/subtitles` · `GET /api/v1/media/video/hls/{quality}/index.m3u8` · `GET /api/v1/media/video/hls/{quality}/{seg}` · `POST /api/v1/media/video/stop` |
| **Archives & Trash** | `POST /api/v1/archive/list` · `POST /api/v1/archive/entry` · `POST /api/v1/archive/compress` · `POST /api/v1/archive/extract` · `GET/DELETE /api/v1/trash/` · `POST /api/v1/trash/{move,restore}` · `DELETE /api/v1/trash/{id}` |
| **Shares & Jobs** | `GET/POST /api/v1/shares/` · `DELETE /api/v1/shares/{id}` · `GET /api/v1/jobs` · `GET /api/v1/events` *(SSE)* |
| **Remote Downloader** | `GET /api/v1/downloads/status` · `POST /api/v1/downloads/probe` · `POST /api/v1/downloads/install-ytdlp` *(Admin)* · `GET/POST/DELETE /api/v1/downloads/` · `POST /api/v1/downloads/{id}/{pause,resume,cancel,retry}` · `DELETE /api/v1/downloads/{id}` |
| **Public Shares** | `GET /api/v1/public/shares/{token}/` · `POST .../unlock` · `GET .../{list,raw,thumb,zip}` · `GET .../video/{info,trickplay,subtitles,hls/...}` |
| **Admin Console** | `GET/POST/PUT/DELETE /api/v1/admin/mounts` · `.../users` · `.../permissions` · `GET /api/v1/admin/audit-logs` · `GET /api/v1/admin/network-info` |

</details>

---

## Development & Testing

### Hot-Reload Development

Run the Go backend and Vite dev server side by side:

```bash
# Terminal 1 — Go API server on :8080
go run ./cmd/filger --host 127.0.0.1 --port 8080

# Terminal 2 — React + Vite dev server on :5173 (proxies /api to :8080)
cd frontend
bun run dev
```

### Automated Test Suites

```bash
# Backend unit, security sandbox, Zip Slip/Bomb, RBAC, FFmpeg HLS/Trickplay & E2E API tests
go test -v -race -count=1 ./...

# Frontend TypeScript check & unit tests
cd frontend
bun run typecheck
bun test
```

---

## Project Structure

```text
filger/
├── cmd/filger/              # CLI entry point, flags & graceful HTTP/TLS server
├── internal/
│   ├── archive/             # Streaming ZIP writer + Zip Slip / Zip Bomb safe extractor
│   ├── audit/               # Structured SQLite audit logger
│   ├── auth/                # Argon2id hashing, sessions, rate limiter, longest-prefix RBAC
│   ├── config/              # YAML + env + flag loader & directory initialization
│   ├── db/                  # Pure-Go SQLite (WAL) connection & embedded SQL migrations
│   ├── downloader/          # Server-side Remote Downloader (HTTP Range, DASH/HLS FFmpeg, yt-dlp, SSRF guard)
│   ├── fs/                  # Sandboxed VFS, cross-OS operations, search & chunked uploads
│   ├── jobs/                # Async background task manager + SSE event broadcaster
│   ├── media/               # FFmpeg HLS engine, GPU auto-probe, Trickplay sprites, SRT→VTT, thumbs
│   ├── server/              # Chi router, security/CSRF middleware & REST API handlers
│   ├── share/               # Public share link token, expiry, password & download quotas
│   └── trash/               # Soft-delete Recycle Bin storage & restore service
├── frontend/                # React 19 + TypeScript + Tailwind CSS v4 + Vite 6 PWA
├── web/                     # Go embed wrapper for built frontend assets (web/dist)
├── deploy/                  # Ready-to-use filger.yaml, systemd, Caddy, Nginx & Cloudflare configs
├── docs/                    # Internet exposure guide & visual documentation assets
├── design/                  # Master UI/UX design file (filger-ui.figcraft)
└── scripts/                 # PowerShell cross-platform single-binary build script
```

### UI/UX Design Source

The complete multi-page UI/UX design system (Design System tokens, Desktop Dark/Light Explorer, Adaptive Video Player + 16:9 Hover Preview, CodeMirror 6 Editor, Public Share, Admin Console, Auth flows, and Mobile Responsive PWA) is included in [`design/filger-ui.figcraft`](design/filger-ui.figcraft).

---

## License

Released under the [MIT License](LICENSE). Copyright © 2026 **Furansu** (`furansugg`).
