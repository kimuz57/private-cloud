# Linux Server Deployment & Security Hardening Guide

This guide covers deploying **Private Personal Media Cloud** on a dedicated Linux server (Ubuntu 22.04/24.04 or Debian 12) where **PostgreSQL runs natively on the host machine** (never inside Docker) and the Next.js web app + `ffmpeg` media worker run as hardened, non-root Docker containers behind an HTTPS Nginx reverse proxy.

---

## 1. Host Storage Setup (Outside Next.js Project)

Create the dedicated media volume on your data disk and grant ownership to the non-root container user (`nextjs`, UID `1001` / GID `1001`):

```bash
sudo mkdir -p /var/data/private-cloud/{originals,thumbnails,previews,chunks}
sudo chown -R 1001:1001 /var/data/private-cloud
sudo chmod 750 /var/data/private-cloud
sudo chmod 750 /var/data/private-cloud/{originals,thumbnails,previews,chunks}
```

> **Moving storage to another drive later:** Mount your new drive (e.g., `/mnt/hdd4tb/private-cloud`), move the 4 folders over keeping UID/GID `1001:1001`, set `HOST_STORAGE_PATH=/mnt/hdd4tb/private-cloud` in `.env`, and restart with `docker compose up -d`. The database stores only relative UUID keys — no database updates are needed.

---

## 2. Native Host PostgreSQL Hardening

### 2.1 Create Least-Privilege Database & Role (`scram-sha-256`)

Connect as `postgres` on the host machine:

```bash
sudo -u postgres psql
```

```sql
-- Enforce scram-sha-256 password hashing
SET password_encryption = 'scram-sha-256';

-- Create least-privilege application role (NO superuser, NO createdb in prod)
CREATE ROLE cloud_app WITH
  LOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  CONNECTION LIMIT 25
  PASSWORD 'REPLACE_WITH_STRONG_UNIQUE_PASSWORD';

CREATE DATABASE private_cloud OWNER cloud_app;

\c private_cloud
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO cloud_app;
```

### 2.2 Configure `postgresql.conf`

Edit `/etc/postgresql/<version>/main/postgresql.conf` so PostgreSQL listens **only** on host loopback (`127.0.0.1`) and the deterministic Docker bridge gateway (`172.28.0.1` defined in `docker-compose.yml`) — **never `*` or a public IP**:

```ini
# /etc/postgresql/<version>/main/postgresql.conf
listen_addresses = '127.0.0.1,172.28.0.1'
port = 5432
password_encryption = scram-sha-256
ssl = on
max_connections = 100
```

> **Important startup note:** Because `172.28.0.1` exists after Docker creates `br-pmcloud` (the first time `docker compose up` creates the network), ensure the `pmcloud_net` bridge exists before restarting PostgreSQL, or configure systemd `After=docker.service` on `postgresql.service` so `172.28.0.1` is always up on boot.

### 2.3 Configure `pg_hba.conf`

Edit `/etc/postgresql/<version>/main/pg_hba.conf` to permit **only** local loopback and the exact `pmcloud_net` Docker subnet (`172.28.0.0/24`) using `scram-sha-256`:

```conf
# TYPE  DATABASE        USER        ADDRESS            METHOD
local   all             postgres                       peer
host    private_cloud   cloud_app   127.0.0.1/32       scram-sha-256
hostssl private_cloud   cloud_app   172.28.0.0/24      scram-sha-256
# Fallback if host PostgreSQL SSL cert is not enabled:
# host  private_cloud   cloud_app   172.28.0.0/24      scram-sha-256
```

Reload PostgreSQL and verify listening sockets:

```bash
sudo systemctl restart postgresql
sudo ss -tlnp | grep 5432
# Expected: ONLY 127.0.0.1:5432 and 172.28.0.1:5432 (NEVER 0.0.0.0:5432)
```

---

## 3. UFW Firewall Rules (Block External Port 5432)

Allow SSH (rate-limited), HTTP (for ACME/redirect), HTTPS, and allow PostgreSQL **strictly** from the internal `br-pmcloud` Docker bridge:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing

# Rate-limited SSH
sudo ufw limit 22/tcp comment 'SSH rate-limited'

# Public web traffic (Nginx HTTPS + Let's Encrypt HTTP redirect)
sudo ufw allow 80/tcp comment 'HTTP redirect / ACME'
sudo ufw allow 443/tcp comment 'HTTPS Nginx'

# Allow ONLY the Docker pmcloud bridge to reach Host PostgreSQL (port 5432 blocked from internet)
sudo ufw allow in on br-pmcloud from 172.28.0.0/24 to 172.28.0.1 port 5432 proto tcp comment 'Docker pmcloud -> Host PostgreSQL'

# Explicitly deny external 5432 & 3000 as defense-in-depth
sudo ufw deny 5432/tcp
sudo ufw deny 3000/tcp

sudo ufw enable
sudo ufw status verbose
```

---

## 4. Exposure Options: Cloudflare Tunnel (Recommended for Localhost-Only Servers) OR Nginx HTTPS

### Option A: Cloudflare Tunnel (`cloudflared`) — Zero Open Public Ports

If your server runs everything on `127.0.0.1` via Cloudflare Tunnel:
1. Keep UFW blocking **all** inbound public ports except rate-limited SSH (you do **not** need ports `80` or `443` open!).
2. Keep `HOST_PORT="3004"` in `.env` so Docker binds only `127.0.0.1:3004 -> container:3000`.
3. In **Cloudflare Zero Trust → Networks → Tunnels → Public Hostname**, add:
   - **Subdomain / Domain:** `cloud.yourdomain.com`
   - **Service:** `HTTP` → `localhost:3004`
4. Set these values in `.env` on the server:
   - `APP_ORIGIN="https://cloud.yourdomain.com"`
   - `COOKIE_SECURE="true"`
   - `TRUST_PROXY="true"` (app reads `CF-Connecting-IP` for accurate rate limiting)
5. **Large file uploads work automatically:** Cloudflare Free caps each single HTTP request at 100 MB, while this app slices uploads into **5 MB chunks** (`/api/upload/chunk`), so multi-GB 4K videos pass through Cloudflare Tunnel seamlessly.

---

### Option B: Nginx Reverse Proxy (HTTPS + Unlimited Chunked Upload + Video Range Streaming)

Install Nginx + Certbot and issue a TLS certificate for your domain (e.g., `cloud.yourdomain.com`):

```bash
sudo apt-get update && sudo apt-get install -y nginx certbot python3-certbot-nginx
sudo certbot --nginx -d cloud.yourdomain.com
```

Create `/etc/nginx/sites-available/private-cloud.conf`:

```nginx
# Rate-limit zone at edge (complements app-level PostgreSQL login rate limiter)
limit_req_zone $binary_remote_addr zone=pmcloud_login:10m rate=10r/m;

server {
    listen 80;
    listen [::]:80;
    server_name cloud.yourdomain.com;

    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name cloud.yourdomain.com;

    ssl_certificate     /etc/letsencrypt/live/cloud.yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/cloud.yourdomain.com/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_timeout 1d;
    ssl_session_cache   shared:SSL:10m;
    ssl_session_tickets off;

    # Hide Nginx version
    server_tokens off;

    # Chunked upload sends 5-10 MB binary chunks (total file size is unlimited).
    # 16M cap per HTTP request protects RAM while comfortably allowing 10 MB chunks.
    client_max_body_size 16M;
    client_body_timeout  120s;
    send_timeout         300s;

    # Edge rate limit on login & 2FA verification endpoints
    location ~ ^/api/auth/login {
        limit_req zone=pmcloud_login burst=10 nodelay;
        limit_req_status 429;

        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header CF-Connecting-IP  "";
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }

    # Chunked uploads: disable request buffering so bytes stream straight to disk
    location /api/upload/ {
        client_max_body_size    16M;
        proxy_request_buffering off;
        proxy_buffering         off;
        proxy_read_timeout      300s;
        proxy_send_timeout      300s;

        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header CF-Connecting-IP  "";
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }

    # Authenticated media streaming & HTTP Range video seeking: disable response buffering
    location /api/media/ {
        proxy_buffering    off;
        proxy_cache        off;
        proxy_read_timeout 300s;

        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header CF-Connecting-IP  "";
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }

    # All other application routes
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        "upgrade";
        proxy_set_header Host              $host;
        proxy_set_header CF-Connecting-IP  "";
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }
}
```

> **Note on `X-Forwarded-For $remote_addr`:** Setting `$remote_addr` (instead of `$proxy_add_x_forwarded_for`) guarantees clients cannot spoof their IP address to bypass the app's PostgreSQL rate limiter when `TRUST_PROXY="true"` is enabled.

Enable and test the Nginx config:

```bash
sudo ln -s /etc/nginx/sites-available/private-cloud.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

---

## 5. Application Deployment & User Provisioning

1. **Prepare `.env` on the server** (copy your local `.env.prod` as `.env`, chmod `600`):
   ```bash
   chmod 600 .env
   ```
   Verify these mandatory production values in `.env`:
   - `DATABASE_URL="postgresql://cloud_app:<STRONG_PASSWORD>@host.docker.internal:5432/private_cloud?schema=public&sslmode=require&connection_limit=10"`
   - `APP_ORIGIN="https://cloud.yourdomain.com"`
   - `APP_ENCRYPTION_KEY="<64-hex-chars generated specifically for production>"`
   - `COOKIE_SECURE="true"`
   - `TRUST_PROXY="true"`
   - `STORAGE_ROOT="/app/storage"`

2. **Build & launch `web` + `worker` containers:**
   ```bash
   docker compose up -d --build
   docker compose ps
   ```

3. **Apply Prisma migrations (using the `worker` container — no Node.js needed on host):**
   ```bash
   docker compose exec worker npx prisma migrate deploy
   ```

4. **Provision accounts via Server CLI (Public `/register` is permanently disabled):**
   ```bash
   # Primary Admin user
   docker compose exec -it worker npx tsx scripts/create-user.ts --username alice --role ADMIN

   # Second shared Member user
   docker compose exec -it worker npx tsx scripts/create-user.ts --username bob --role MEMBER

   # Optional Read-Only Portfolio Demo user
   docker compose exec -it worker npx tsx scripts/create-user.ts --username portfolio --role DEMO
   ```

5. **Verify Health & Security Headers:**
   ```bash
   curl -sS https://cloud.yourdomain.com/api/health
   curl -I https://cloud.yourdomain.com/login
   ```
   Verify responses include `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Strict-Transport-Security`.

---

## 6. Backup & Recovery Checklist

- **PostgreSQL daily encrypted backup (host cron):**
  ```bash
  pg_dump -U postgres -Fc private_cloud > /var/backups/private_cloud_$(date +%F).dump
  ```
- **Media backup:** Mirror `/var/data/private-cloud/originals/` off-site (e.g., `restic` or encrypted `rclone` to Backblaze B2 / S3). Thumbnails and previews can always be regenerated from `originals/`.
- **Manual Trash Auto-Purge check:**
  ```bash
  docker compose exec worker npx tsx scripts/run-trash-cleanup.ts
  ```
- **Emergency 2FA reset (if a user loses their authenticator device):**
  ```bash
  sudo -u postgres psql -d private_cloud -c "UPDATE users SET totp_enabled = false, totp_secret = NULL, totp_last_used_step = NULL WHERE username = 'alice';"
  ```
