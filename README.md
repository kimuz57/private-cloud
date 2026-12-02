# Private Personal Media Cloud

A self-hosted, production-hardened personal photo and video vault inspired by Apple Photos and Google Photos — built with **Next.js App Router (TypeScript)**, **Tailwind CSS**, **Prisma ORM**, **Host-native PostgreSQL**, **`sharp`**, and an **`ffmpeg` background worker**.

Designed for **two private shared users (`ADMIN` + `MEMBER`)** plus an isolated, **100% read-only `DEMO` role** for safe portfolio showcasing.

---

## Architecture Overview

```mermaid
flowchart LR
  Browser["Browser (Mobile / Desktop)\nCookie-Only State (Zero Web Storage)"]
  Nginx["Nginx Reverse Proxy\nHTTPS TLS 1.3 · No Buffering\nX-Real-IP / X-Forwarded-Proto"]

  subgraph Docker["Docker Bridge (172.28.0.0/24 · Non-Root UID 1001)"]
    Web["web container\nNext.js Standalone\nAuth · Chunked Upload · Range Streaming"]
    Worker["worker container (concurrency=1)\nffmpeg 720p faststart + WebP Thumb\nDaily 30-Day Trash Auto-Purge"]
  end

  subgraph Host["Linux Host Machine"]
    PG[("Native PostgreSQL\n127.0.0.1 & 172.28.0.1:5432\nscram-sha-256 · UFW Protected")]
    Storage[("/var/data/private-cloud\noriginals/ · thumbnails/\npreviews/ · chunks/\n(NEVER in public/)")]
  end

  Browser -->|HTTPS 443| Nginx
  Nginx -->|127.0.0.1:3000| Web
  Web -->|host.docker.internal:5432| PG
  Worker -->|host.docker.internal:5432\nFOR UPDATE SKIP LOCKED| PG
  Web --> Storage
  Worker --> Storage
```

---

## Security Architecture (Security-First Design)

Every security control is enforced server-side and verified with automated unit tests (`src/lib/__tests__/`):

| Area | Implementation |
| :--- | :--- |
| **Cookie-Only State (Zero Web Storage)** | Strictly zero `localStorage` or `sessionStorage` anywhere in the codebase — enforced by custom ESLint rules (`no-restricted-globals` & `no-restricted-properties`). Even Light/Dark/System theme preferences are persisted in an SSR-readable cookie (`pmcloud_theme`) for zero-flicker rendering. |
| **Opaque Database Sessions** | 256-bit cryptographically random session tokens; only their **SHA-256 hash** is persisted in PostgreSQL (`sessions`), enabling instant per-device revocation. Cookies use `HttpOnly`, `Secure` (`__Host-` prefix in production), `SameSite=Lax`, `Path=/`. |
| **Argon2id + Constant-Time Login** | Passwords hashed with **Argon2id** (`64 MiB`, `timeCost: 3`, `parallelism: 4`). Non-existent usernames verify against a dummy Argon2id hash to prevent timing-based username enumeration. |
| **No Public Registration** | `/register` and `/api/auth/register` return `404`. Accounts are provisioned exclusively via server CLI (`scripts/create-user.ts`). |
| **2FA (TOTP) + Encryption at Rest** | RFC 6238 6-digit TOTP with locally generated QR codes (zero external APIs), **AES-256-GCM** secret encryption at rest, **session rotation** upon 2FA verification (prevents session fixation), and **replay protection** via `totp_last_used_step`. |
| **Brute-Force Protection** | PostgreSQL-backed rate limiter (`rate_limits`) across per-IP, per-username, and per-user TOTP buckets with temporary lockouts and `429 Retry-After` responses. |
| **CSRF & Security Headers** | Strict `Origin` / `Referer` / `Sec-Fetch-Site` validation on all mutating API routes (`POST`, `PUT`, `PATCH`, `DELETE`) in both Edge Middleware and route handlers, paired with `CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `COOP/CORP`, and `HSTS`. |
| **Authenticated Media & Path Guards** | Zero media stored in `public/`. All assets stream through `/api/media/[id]/{thumb,preview,original}` after cookie session + RBAC checks. Files on disk use strict `<uuid>.<ext>` keys validated with `path.resolve()` + `fs.realpath()` symlink containment guards. |
| **Magic-Byte Upload Verification** | Never trusts file extensions or client MIME headers — inspects raw binary headers (`JPEG`, `PNG`, `WebP`, `GIF`, `AVIF`, `HEIC`, `MP4`, `MOV`, `WebM`, `MKV`) and rejects HTML, SVG (XSS), scripts, PDFs, and executables. |
| **RBAC & Read-Only `DEMO` Role** | Three roles (`ADMIN`, `MEMBER`, `DEMO`) with `visibilityScope` (`PRIVATE` / `DEMO`). `DEMO` is enforced at both the API guard layer (`403 DEMO_READ_ONLY`) and Prisma query layer (`visibilityScope = 'DEMO'` only, zero access to private items or Trash). Only `ADMIN` can curate `DEMO` visibility. |

---

## Bandwidth Optimization & Media Pipeline

1. **Resumable 5 MB Chunked Uploads (Unlimited File Size):** Client slices large photos and 4K videos into 5 MB chunks (`/api/upload/init` → `/chunk` → `/complete`). The server streams every chunk straight to disk via Node.js `pipeline()` and computes the **SHA-256 hash on the fly** without ever loading full files into Node.js RAM. Interrupted uploads resume cleanly via `/api/upload/status`.
2. **SHA-256 Deduplication:** Duplicate uploads within the active scope are detected automatically and linked cleanly without wasting disk space.
3. **Byte-for-Byte Original Preservation + Low-Bandwidth Previews:**
   - **Originals** stay 100% untouched in `STORAGE_ROOT/originals/`.
   - **Photos** immediately generate two WebP derivatives with `sharp` (auto-rotated from EXIF): **~400px Grid Thumbnail** and **~1280px Lightbox Preview**. Full originals are fetched only when clicking **View Original** or **Download**.
   - **Videos** enqueue a `VIDEO_TRANSCODE` job in PostgreSQL (`media_jobs`). The dedicated background worker (`concurrency = 1`, atomic `FOR UPDATE SKIP LOCKED`) runs `ffmpeg` to produce a **~400px WebP cover** and a **720p H.264/AAC `-movflags +faststart` MP4 preview**.
4. **HTTP Range Streaming (`206 Partial Content`):** Video previews and original downloads support RFC 9110 byte ranges (`Accept-Ranges: bytes`, `ETag` / `304`, CRLF-safe RFC 5987 `Content-Disposition`) for instant scrubbing without buffering entire videos.
5. **True Capture Timeline:** Extracts `DateTimeOriginal` via `exifr` (photos) and `creation_time` + rotation-aware dimensions via `ffprobe` (videos), falling back to `uploadedAt`.

---

## Features

- **Timeline Gallery:** Chronological day-grouped grid (`Today`, `Yesterday`, capture dates) with Infinite Scroll, Filters (`All`, `Photos`, `Videos`, `Favorites`), Sort (`Newest` / `Oldest`), and one-click Heart Favorites (`media_favorites`).
- **Drag & Drop Upload Manager Drawer:** Global drag-and-drop overlay, per-file progress bars, duplicate detection badges, and one-click Retry/Resume.
- **Lightbox Viewer:** Low-bandwidth preview by default, on-demand **View Original**, **Download Original**, keyboard shortcuts (`←`, `→`, `Esc`, `I`, `F`), EXIF/Codec Info Drawer, **ADMIN** `PRIVATE`/`DEMO` curation toggle, and **Move to Trash**.
- **Albums & Multi-Select:** Create albums, rename/edit descriptions, set custom album covers, upload directly into an album, or multi-select items on Timeline to create/add to albums.
- **30-Day Trash & Auto-Purge:** Soft-delete recovery with per-item countdown badges (`30 days left`), single/batch **Restore**, **Delete Permanently**, **Empty Trash**, and a daily automatic cleanup job in the background worker removing expired records from both PostgreSQL and disk.
- **Security Settings (`/settings/security`):** Full 2FA TOTP enrollment/disable flow and Active Sessions manager with instant per-device revocation.

---

## Local Development Quickstart

### Prerequisites
- **Node.js 22+** (tested on Node 24)
- **PostgreSQL 15+** running natively on your host machine
- **`ffmpeg` & `ffprobe`** installed on `PATH` (for video metadata & transcoding)

### Setup & Run
```bash
# 1. Install dependencies & generate Prisma Client
npm install
npx prisma generate

# 2. Configure local environment (edit DATABASE_URL & generate APP_ENCRYPTION_KEY)
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 3. Apply database migrations
npm run prisma:migrate:dev -- --name init

# 4. Provision accounts via server CLI (min 12 chars, letters + numbers)
npm run user:create -- --username admin --role ADMIN
npm run user:create -- --username demo --role DEMO

# 5. Start Next.js web server (Terminal 1)
npm run dev

# 6. Start Background Media Worker for video transcoding & cleanup (Terminal 2)
npm run worker
```

Open `http://localhost:3000/login` (health check at `http://localhost:3000/api/health`).

### Storage Path Configuration
To store media on another disk locally, update `STORAGE_ROOT` in `.env` (must remain outside `public/`):
```env
STORAGE_ROOT="D:/my-private-cloud-storage"
```

---

## Testing & Verification

```bash
npm test              # Vitest suite (security, crypto, Argon2id, TOTP, CSRF, rate limit, sharp, ffmpeg, Range streaming, Trash/RBAC)
npm run typecheck     # TypeScript strict check
npm run lint          # ESLint (including hard ban on localStorage / sessionStorage)
npm run build         # Production Next.js standalone build
npm run worker:cleanup # Run one-shot 30-day Trash & expired upload cleanup
```

---

## Production Deployment (Linux + Docker + Host PostgreSQL)

See **[DEPLOY_SECURITY.md](./DEPLOY_SECURITY.md)** for complete production deployment instructions, including:
- Host PostgreSQL `postgresql.conf` & `pg_hba.conf` (`scram-sha-256` restricted to `127.0.0.1` + Docker bridge `172.28.0.0/24`)
- UFW firewall hardening (blocking external port `5432` and `3000`)
- Nginx HTTPS Reverse Proxy config with unbuffered chunked upload & HTTP Range video streaming
- Multi-stage non-root Docker Compose deployment (`web` + `worker` only — zero PostgreSQL container)
