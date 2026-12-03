# คู่มือการ Deploy และเพิ่มความปลอดภัยบนเซิร์ฟเวอร์ Linux

คู่มือนี้ครอบคลุมการติดตั้งและตั้งค่าความปลอดภัยของ **Private Personal Media Cloud** บนเซิร์ฟเวอร์ Linux (Ubuntu 22.04/24.04 หรือ Debian 12) โดยยึดสถาปัตยกรรมหลักดังนี้:
- **PostgreSQL รันแบบ Native บนเครื่อง Linux Host เท่านั้น** *(ไม่รัน PostgreSQL ใน Docker)*
- **Next.js Web App + `ffmpeg` Media Worker** รันใน Docker Container แบบ non-root (`UID 1001`) พร้อมแยกสิทธิ์ขั้นต่ำ (`cap_drop: ALL`, `no-new-privileges`)
- เปิดออกอินเทอร์เน็ตผ่าน **Cloudflare Tunnel (แนะนำสำหรับเซิร์ฟเวอร์ที่รันเฉพาะ localhost)** หรือ **Nginx Reverse Proxy (HTTPS)**

---

## 1. เตรียมโฟลเดอร์เก็บไฟล์สื่อบนเครื่อง Host (นอกโปรเจกต์ Next.js)

สร้างโฟลเดอร์เก็บไฟล์รูปภาพ/วิดีโอบนดิสก์ข้อมูล และกำหนดเจ้าของให้ตรงกับ user ภายใน container (`nextjs`, UID `1001` / GID `1001`):

```bash
sudo mkdir -p /var/data/private-cloud/{originals,thumbnails,previews,chunks}
sudo chown -R 1001:1001 /var/data/private-cloud
sudo chmod 750 /var/data/private-cloud
sudo chmod 750 /var/data/private-cloud/{originals,thumbnails,previews,chunks}
```

> **การย้ายไฟล์ไปฮาร์ดดิสก์ลูกใหม่ในอนาคต:** แค่ mount ดิสก์ใหม่ (เช่น `/mnt/hdd4tb/private-cloud`), ย้ายทั้ง 4 โฟลเดอร์ไปโดยคงสิทธิ์ `1001:1001`, แก้ `HOST_STORAGE_PATH=/mnt/hdd4tb/private-cloud` ใน `.env` แล้วรัน `docker compose up -d` ไม่ต้องแก้ข้อมูลในฐานข้อมูลเลย เพราะฐานข้อมูลเก็บเฉพาะ relative UUID key เท่านั้น

---

## 2. ตั้งค่าความปลอดภัยให้ PostgreSQL บนเครื่อง Host

### 2.1 สร้างฐานข้อมูลและ Role สิทธิ์ขั้นต่ำ (`scram-sha-256`)

เชื่อมต่อ PostgreSQL ในฐานะ `postgres` บนเครื่อง Host:

```bash
sudo -u postgres psql
```

```sql
-- บังคับใช้การแฮชรหัสผ่านแบบ scram-sha-256
SET password_encryption = 'scram-sha-256';

-- สร้าง Role สำหรับแอปแบบสิทธิ์ขั้นต่ำ (ไม่มี superuser และไม่มี createdb ใน production)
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

> **หมายเหตุเรื่องรหัสผ่าน:** แนะนำให้ใช้ตัวอักษรและตัวเลขยาว 24+ ตัว หรือหากมีอักขระพิเศษ (`@`, `#`, `:`, `/`, `%`) ให้ URL-encode ในค่า `DATABASE_URL` ด้วย

### 2.2 สร้าง Docker Bridge Network ก่อนรีสตาร์ท PostgreSQL (ครั้งแรก)

เนื่องจาก `docker-compose.yml` กำหนด subnet ตายตัวคือ `172.28.0.0/24` (gateway `172.28.0.1`, interface `br-pmcloud`) แนะนำให้สร้าง network ล่วงหน้าก่อนเพื่อให้ IP `172.28.0.1` พร้อมใช้งานตอนสั่งรีสตาร์ท PostgreSQL:

```bash
docker compose up --no-start
```

### 2.3 ตั้งค่า `postgresql.conf`

แก้ไข `/etc/postgresql/<version>/main/postgresql.conf` ให้ PostgreSQL รับการเชื่อมต่อ**เฉพาะ** `127.0.0.1` และ Docker bridge gateway `172.28.0.1` เท่านั้น (**ห้ามตั้งเป็น `*` หรือ IP สาธารณะเด็ดขาด**):

```ini
# /etc/postgresql/<version>/main/postgresql.conf
listen_addresses = '127.0.0.1,172.28.0.1'
port = 5432
password_encryption = scram-sha-256
ssl = on
max_connections = 100
```

> **ข้อควรระวังเมื่อรีบูตเครื่องเซิร์ฟเวอร์:** เพราะ `172.28.0.1` จะถูกสร้างขึ้นหลัง Docker ทำงาน แนะนำให้ตั้ง systemd override ให้ `postgresql.service` รอ `docker.service` (`sudo systemctl edit postgresql` แล้วเพิ่ม `[Unit]` → `After=docker.service`) เพื่อให้หลังรีบูตเครื่อง PostgreSQL bind `172.28.0.1` ได้ทุกครั้ง

### 2.4 ตั้งค่า `pg_hba.conf`

แก้ไข `/etc/postgresql/<version>/main/pg_hba.conf` เพื่ออนุญาตเฉพาะ loopback ภายในเครื่อง และวง Docker `pmcloud_net` (`172.28.0.0/24`) ด้วย `scram-sha-256` เท่านั้น:

```conf
# TYPE  DATABASE        USER        ADDRESS            METHOD
local   all             postgres                       peer
host    private_cloud   cloud_app   127.0.0.1/32       scram-sha-256
hostssl private_cloud   cloud_app   172.28.0.0/24      scram-sha-256
# กรณีเครื่อง Host ไม่ได้เปิด SSL cert ของ PostgreSQL ให้ใช้บรรทัดนี้แทน hostssl:
# host  private_cloud   cloud_app   172.28.0.0/24      scram-sha-256
```

รีสตาร์ท PostgreSQL และตรวจสอบพอร์ตที่เปิดฟังอยู่:

```bash
sudo systemctl restart postgresql
sudo ss -tlnp | grep 5432
# ผลลัพธ์ที่ถูกต้อง: ต้องเห็นเฉพาะ 127.0.0.1:5432 และ 172.28.0.1:5432 (ห้ามเห็น 0.0.0.0:5432)
```

---

## 3. ตั้งค่า UFW Firewall (บล็อกพอร์ต 5432 และพอร์ตแอปจากภายนอก)

เปิดเฉพาะพอร์ตที่จำเป็นจริง และอนุญาตให้เข้าพอร์ต `5432` ได้**เฉพาะจาก interface `br-pmcloud` ของ Docker เท่านั้น**:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing

# เปิด SSH แบบจำกัดความถี่กัน brute-force
sudo ufw limit 22/tcp comment 'SSH rate-limited'

# [ข้าม 2 บรรทัดนี้ได้เลย หากใช้ Cloudflare Tunnel แบบ Option A ด้านล่าง]
# sudo ufw allow 80/tcp comment 'HTTP redirect / ACME'
# sudo ufw allow 443/tcp comment 'HTTPS Nginx'

# อนุญาตเฉพาะ Docker bridge br-pmcloud เชื่อมต่อ PostgreSQL บน Host
sudo ufw allow in on br-pmcloud from 172.28.0.0/24 to 172.28.0.1 port 5432 proto tcp comment 'Docker pmcloud -> Host PostgreSQL'

# ปิดพอร์ตภายในจากอินเทอร์เน็ตแบบชัดเจน (Defense-in-Depth)
sudo ufw deny 5432/tcp
sudo ufw deny 3000/tcp
sudo ufw deny 3004/tcp

sudo ufw enable
sudo ufw status verbose
```

---

## 4. ช่องทางเชื่อมต่อออกอินเทอร์เน็ต: Cloudflare Tunnel (แนะนำ) หรือ Nginx HTTPS

### ตัวเลือก A: Cloudflare Tunnel (`cloudflared`) — ไม่ต้องเปิดพอร์ตขาเข้าบนเซิร์ฟเวอร์เลย (แนะนำ)

เหมาะสำหรับเซิร์ฟเวอร์ที่รันทุกแอปบน `127.0.0.1` ผ่าน Cloudflare Tunnel:

1. บน UFW ไม่จำเป็นต้องเปิดพอร์ต `80` หรือ `443` เลย (เหลือแค่ SSH rate-limited)
2. คงค่า `HOST_PORT="3004"` ใน `.env` เพื่อไม่ให้ชนพอร์ตแอปอื่น (`3000–3003`, `8080`, `8081`) โดย Docker จะผูกเฉพาะ `127.0.0.1:3004 -> container:3000`
3. ในหน้าแดชบอร์ด **Cloudflare Zero Trust → Networks → Tunnels → Public Hostname** เพิ่มรายการ:
   - **Subdomain / Domain:** `cloud.yourdomain.com`
   - **Service:** `HTTP` → `http://127.0.0.1:3004`
4. ตั้งค่าเหล่านี้ใน `.env` บนเซิร์ฟเวอร์:
   - `APP_ORIGIN="https://cloud.yourdomain.com"` *(ห้ามมี `/` ต่อท้าย)*
   - `COOKIE_SECURE="true"`
   - `TRUST_PROXY="true"` *(ให้แอพอ่าน IP จริงจาก header `CF-Connecting-IP` สำหรับ Rate Limit)*
5. **อัปโหลดไฟล์ใหญ่หลาย GB ได้อัตโนมัติ:** แม้แพ็กเกจ Cloudflare Free จะจำกัดขนาดต่อ 1 HTTP request ไว้ที่ 100 MB แต่ระบบนี้อัปโหลดแบบแบ่งชิ้นละ **5 MB** (`/api/upload/chunk`) จึงสามารถอัปโหลดวิดีโอ 4K หลาย GB ผ่าน Cloudflare Tunnel ได้ทันที
6. **เสริมเกราะชั้นนอก (Defense-in-Depth) บน Cloudflare Dashboard:**
   - แอปมีระบบ Edge Rate Limiter + CSRF Origin Check + Opaque Cookie Gate ตัด request เถื่อนใน `src/middleware.ts` อยู่แล้ว
   - แนะนำเปิด **Cloudflare WAF Rate Limiting** (ฟรี 1 กฎ เช่น จำกัด `/api/*` หรือ `/api/auth/login` ต่อ IP) เพื่อตัด botnet ตั้งแต่ฝั่ง Cloudflare ก่อนทราฟฟิกวิ่งมาถึงเครื่องคุณ
   - หากใช้คนเดียวหรือเฉพาะคนในครอบครัว สามารถเปิด **Cloudflare Zero Trust Access** (เช่น บังคับ OTP อีเมลเฉพาะที่อนุญาต) ครอบโดเมนอีกชั้นได้ฟรี

---

### ตัวเลือก B: Nginx Reverse Proxy (HTTPS + Chunked Upload + Video Range Streaming)

สำหรับเซิร์ฟเวอร์ที่เปิดพอร์ต 80/443 เองโดยไม่ใช้ Cloudflare Tunnel ให้ติดตั้ง Nginx + Certbot และออกใบรับรอง TLS:

```bash
sudo apt-get update && sudo apt-get install -y nginx certbot python3-certbot-nginx
sudo certbot --nginx -d cloud.yourdomain.com
```

สร้างไฟล์ `/etc/nginx/sites-available/private-cloud.conf` *(ปรับพอร์ต `3004` ให้ตรงกับ `HOST_PORT` ใน `.env`)*:

```nginx
# จำกัดความถี่หน้าด่านสำหรับ endpoint ล็อกอิน (ทำงานซ้อนกับระบบ lockout ใน PostgreSQL)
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

    # ซ่อนเลขเวอร์ชัน Nginx
    server_tokens off;

    # Chunked upload ส่งชิ้นละ 5-10 MB (ขนาดไฟล์รวมไม่จำกัด)
    # ล็อกไว้ที่ 16M ต่อ request เพื่อป้องกันการยิง payload ใหญ่จน RAM เต็ม
    client_max_body_size 16M;
    client_body_timeout  120s;
    send_timeout         300s;

    # จำกัดอัตราการยิงหน้า login และ 2FA
    location ~ ^/api/auth/login {
        limit_req zone=pmcloud_login burst=10 nodelay;
        limit_req_status 429;

        proxy_pass http://127.0.0.1:3004;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header CF-Connecting-IP  "";
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }

    # Chunked upload: ปิด request buffering เพื่อให้ข้อมูลไหลลงดิสก์ตรงๆ ไม่กิน RAM
    location /api/upload/ {
        client_max_body_size    16M;
        proxy_request_buffering off;
        proxy_buffering         off;
        proxy_read_timeout      300s;
        proxy_send_timeout      300s;

        proxy_pass http://127.0.0.1:3004;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header CF-Connecting-IP  "";
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }

    # สตรีมรูป/วิดีโอและ HTTP Range seeking: ปิด response buffering และ cache ของ proxy
    location /api/media/ {
        proxy_buffering    off;
        proxy_cache        off;
        proxy_read_timeout 300s;

        proxy_pass http://127.0.0.1:3004;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header CF-Connecting-IP  "";
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }

    # เส้นทางอื่นๆ ทั้งหมดของแอป
    location / {
        proxy_pass http://127.0.0.1:3004;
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

> **เหตุผลที่ต้องตั้ง `X-Forwarded-For $remote_addr` และ `CF-Connecting-IP ""`:** เพื่อล้าง header ที่ผู้โจมตีอาจปลอมส่งมาเอง ป้องกันการปลอม IP เพื่อหลบระบบ Rate Limit เมื่อเปิด `TRUST_PROXY="true"`

เปิดใช้งานและทดสอบคอนฟิก Nginx:

```bash
sudo ln -s /etc/nginx/sites-available/private-cloud.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

---

## 5. ขั้นตอน Deploy แอปและการสร้างบัญชีผู้ใช้

1. **สร้างและตั้งค่า `.env` บนเซิร์ฟเวอร์** (ล็อกสิทธิ์ให้อ่านได้เฉพาะเจ้าของไฟล์):
   ```bash
   cp .env.example .env
   openssl rand -hex 32   # ใช้ค่านี้ใส่ใน APP_ENCRYPTION_KEY
   nano .env
   chmod 600 .env
   ```
   ตรวจสอบค่าสำคัญใน `.env` ให้ครบถ้วน:
   - `DATABASE_URL="postgresql://cloud_app:<รหัสผ่านDB>@host.docker.internal:5432/private_cloud?schema=public&sslmode=prefer&connection_limit=10"` *(ถ้า Host PostgreSQL เปิด SSL แล้วเปลี่ยนเป็น `sslmode=require` ได้)*
   - `APP_ORIGIN="https://cloud.yourdomain.com"` *(ตรงกับโดเมนจริงเป๊ะๆ ห้ามมี `/` ต่อท้าย)*
   - `APP_ENCRYPTION_KEY="<ค่าสุ่ม 64 ตัวอักษร hex สำหรับ production>"`
   - `COOKIE_SECURE="true"`
   - `TRUST_PROXY="true"`
   - `STORAGE_ROOT="/app/storage"`
   - `HOST_STORAGE_PATH="/var/data/private-cloud"`
   - `HOST_PORT="3004"`

2. **Build และรัน container `web` + `worker`:**
   ```bash
   docker compose up -d --build
   docker compose ps
   ```

3. **รัน Prisma Migration (สั่งผ่าน container `worker` — ไม่ต้องลง Node.js บน Host):**
   ```bash
   docker compose exec worker npx prisma migrate deploy
   ```

4. **สร้างบัญชีผู้ใช้ผ่าน Server CLI (หน้า `/register` สาธารณะถูกปิดถาวร):**
   ```bash
   # บัญชีผู้ดูแลหลัก (Admin)
   docker compose exec -it worker npx tsx scripts/create-user.ts --username alice --role ADMIN

   # บัญชีสมาชิกคนที่สอง (Member)
   docker compose exec -it worker npx tsx scripts/create-user.ts --username bob --role MEMBER

   # (ตัวเลือก) บัญชี Demo แบบอ่านอย่างเดียวสำหรับโชว์ Portfolio
   docker compose exec -it worker npx tsx scripts/create-user.ts --username portfolio --role DEMO
   ```

5. **ตรวจสอบสถานะการทำงานและ Security Headers:**
   ```bash
   curl -sS https://cloud.yourdomain.com/api/health
   curl -I https://cloud.yourdomain.com/login
   ```
   ตรวจสอบว่า response มี header ด้านความปลอดภัยครบถ้วน ได้แก่ `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` และ `Strict-Transport-Security`

---

## 6. การสำรองข้อมูล (Backup) และการกู้คืนฉุกเฉิน

- **สำรองฐานข้อมูล PostgreSQL รายวัน (ตั้ง cron บนเครื่อง Host):**
  ```bash
  pg_dump -U postgres -Fc private_cloud > /var/backups/private_cloud_$(date +%F).dump
  ```
- **สำรองไฟล์สื่อ:** ซิงก์โฟลเดอร์ `/var/data/private-cloud/originals/` ไปเก็บนอกเครื่อง (เช่น ใช้ `restic` หรือ `rclone` แบบเข้ารหัสไป Backblaze B2 / S3) โดยไม่ต้องสำรอง `thumbnails/` และ `previews/` เพราะสามารถสร้างใหม่จาก `originals/` ได้เสมอ
- **สั่งล้างถังขยะที่เกิน 30 วันแบบแมนนวล (ปกติ worker จะล้างอัตโนมัติทุกวัน):**
  ```bash
  docker compose exec worker npx tsx scripts/run-trash-cleanup.ts
  ```
- **รีเซ็ต 2FA ฉุกเฉิน (กรณีมือถือหายหรือเข้าแอป Authenticator ไม่ได้):**
  ```bash
  sudo -u postgres psql -d private_cloud -c "UPDATE users SET totp_enabled = false, totp_secret = NULL, totp_last_used_step = NULL WHERE username = 'alice';"
  ```
