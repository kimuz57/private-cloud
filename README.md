# Private Personal Media Cloud

เว็บแอปพลิเคชันเก็บรูปภาพและวิดีโอส่วนตัวแบบ Self-Hosted สไตล์ **Apple Photos / Google Photos** พัฒนาแบบ Full-Stack ด้วย **Next.js App Router (TypeScript)**, **Tailwind CSS**, **Prisma ORM**, **PostgreSQL บนเครื่อง Linux จริง**, **`sharp`** และ **Background Media Worker (`ffmpeg`)**

ออกแบบมาเพื่อใช้งานจริงอย่างปลอดภัยสำหรับ **ผู้ใช้ส่วนตัว 2 คน (`ADMIN` + `MEMBER`)** พร้อมโครงสร้าง **บัญชี `DEMO` แบบอ่านอย่างเดียว 100%** สำหรับเปิดแสดงใน Portfolio โดยไม่เสี่ยงข้อมูลส่วนตัวรั่วไหล

---

## สถาปัตยกรรมระบบ (Architecture Overview)

```mermaid
flowchart LR
  Browser["Browser (Mobile / Desktop)\nCookie-Only State (ไม่ใช้ Web Storage)"]
  Nginx["Nginx Reverse Proxy\nHTTPS TLS 1.3 · ปิด Buffering\nX-Real-IP / X-Forwarded-Proto"]

  subgraph Docker["Docker Bridge (172.28.0.0/24 · Non-Root UID 1001)"]
    Web["web container\nNext.js Standalone\nAuth · Chunked Upload · Range Streaming"]
    Worker["worker container (concurrency=1)\nffmpeg 720p faststart + ปก WebP\nเก็บกวาดถังขยะ 30 วันอัตโนมัติ"]
  end

  subgraph Host["Linux Host Machine"]
    PG[("PostgreSQL บนเครื่องจริง\n127.0.0.1 & 172.28.0.1:5432\nscram-sha-256 · ปิดพอร์ตด้วย UFW")]
    Storage[("/var/data/private-cloud\noriginals/ · thumbnails/\npreviews/ · chunks/\n(ห้ามเก็บใน public/)")]
  end

  Browser -->|HTTPS 443| Nginx
  Nginx -->|127.0.0.1:3000| Web
  Web -->|host.docker.internal:5432| PG
  Worker -->|host.docker.internal:5432\nFOR UPDATE SKIP LOCKED| PG
  Web --> Storage
  Worker --> Storage
```

---

## การออกแบบด้านความปลอดภัย (Security Decisions)

มาตรการความปลอดภัยทั้งหมดบังคับใช้ฝั่ง Server และมีชุดทดสอบอัตโนมัติใน `src/lib/__tests__/` ครอบคลุมครบทุกส่วน:

| ด้านความปลอดภัย | แนวทางที่ใช้งานจริง |
| :--- | :--- |
| **Cookie-Only State (ห้ามใช้ Web Storage)** | ไม่มี `localStorage` หรือ `sessionStorage` แม้แต่จุดเดียวในโค้ด — บังคับล็อกด้วยกฎ ESLint (`no-restricted-globals` / `no-restricted-properties`) แม้แต่การจำธีม Dark/Light/System ก็เก็บใน Cookie (`pmcloud_theme`) และเรนเดอร์ฝั่ง SSR แบบไร้การกะพริบ |
| **Opaque Database Sessions** | สร้าง Session Token แบบสุ่ม 256-bit (32 bytes) และเก็บเฉพาะค่า **SHA-256 Hash** ลงตาราง `sessions` บน PostgreSQL ทำให้สั่งเพิกถอน Session รายอุปกรณ์ได้ทันที ตั้ง Cookie เป็น `HttpOnly`, `Secure` (ใช้ prefix `__Host-` บน HTTPS), `SameSite=Lax`, `Path=/` |
| **Argon2id + ป้องกัน Timing Attack** | เข้ารหัสรหัสผ่านด้วย **Argon2id** (`64 MiB`, `timeCost: 3`, `parallelism: 4`) และตรวจรหัสผ่านแบบ Constant-Time (เทียบกับ Dummy Hash เมื่อไม่พบชื่อผู้ใช้) เพื่อป้องกันการเดาชื่อบัญชีจากเวลาตอบกลับ |
| **ปิดระบบสมัครสมาชิกสาธารณะ** | ไม่มีหน้า `/register` และ Middleware ตอบ `404` ทันที สร้างบัญชีได้เฉพาะฝั่ง Server ผ่าน CLI (`scripts/create-user.ts`) เท่านั้น |
| **2FA (TOTP) + เข้ารหัส Secret ใน DB** | รองรับยืนยันตัวตน 2 ชั้นมาตรฐาน RFC 6238 (สร้าง QR Code ภายในเครื่อง ไม่ส่ง Secret ออกนอกเซิร์ฟเวอร์), เข้ารหัส `totpSecret` ด้วย **AES-256-GCM**, หมุน Session Token ใหม่หลังผ่าน 2FA กัน Session Fixation และบันทึก `totp_last_used_step` กันการใช้รหัส 6 หลักซ้ำ |
| **Brute-Force Rate Limiting** | จำกัดจำนวนครั้งการล็อกอินและกรอก 2FA โดยเก็บสถานะใน PostgreSQL (`rate_limits`) แยกตามทั้ง IP และ Username พร้อม Lockout ชั่วคราวและส่ง header `429 Retry-After` |
| **CSRF & Security Headers** | ตรวจ `Origin` / `Referer` / `Sec-Fetch-Site` บนทุก Mutating API (`POST`, `PUT`, `PATCH`, `DELETE`) ทั้งใน Middleware และ Route Handler พร้อมตั้ง `CSP`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `COOP/CORP` และ `HSTS` |
| **Authenticated Media & Path Traversal Guard** | ไม่เก็บไฟล์มีเดียใน `public/` เด็ดขาด ทุกไฟล์เสิร์ฟผ่าน `/api/media/[id]/{thumb,preview,original}` หลังตรวจ Cookie + สิทธิ์ผู้ใช้ทุกครั้ง ตั้งชื่อไฟล์บนดิสก์เป็น `<uuid>.<ext>` เท่านั้น และตรวจทั้ง `path.resolve()` + `fs.realpath()` ป้องกันทั้ง `../` และ Symlink escape |
| **ตรวจ Magic Bytes (File Signature)** | ไม่เชื่อแค่ส่วนขยายหรือ `Content-Type` จากผู้ใช้ แต่ตรวจ Binary Header จริงของไฟล์ (`JPEG`, `PNG`, `WebP`, `GIF`, `AVIF`, `HEIC`, `MP4`, `MOV`, `WebM`, `MKV`) และปฏิเสธ HTML, SVG (กัน XSS), สคริปต์, PDF หรือไฟล์ Executable ทันที |
| **RBAC & แยกสิทธิ์บัญชี `DEMO`** | แบ่ง Role เป็น `ADMIN`, `MEMBER`, `DEMO` ควบคู่กับ `visibilityScope` (`PRIVATE` / `DEMO`) โดยบังคับให้ `DEMO` เป็น **Read-Only 100%** ทั้งระดับ API Guard (`403 DEMO_READ_ONLY`) และระดับ Prisma Query (เห็นเฉพาะข้อมูล `DEMO`, เข้า Trash ไม่ได้) และมีเพียง `ADMIN` ที่สลับ scope เป็น `DEMO` เพื่อคัดรูปโชว์ใน Portfolio ได้ |

---

## กลยุทธ์ประหยัดแบนด์วิดท์และการประมวลผลมีเดีย (Bandwidth Optimization)

1. **Chunked / Resumable Upload (ไม่จำกัดขนาดไฟล์):** แบ่งไฟล์ขนาดใหญ่ฝั่ง Client เป็นชิ้นละ 5 MB ส่งผ่าน `/api/upload/init` → `/chunk` → `/complete` ฝั่ง Server เขียนลงดิสก์แบบ **Node Stream (`pipeline`)** และคำนวณ **SHA-256 Hash** ระหว่างประกอบไฟล์โดยไม่โหลดทั้งไฟล์เข้า RAM รองรับการกด Retry เพื่อส่งต่อเฉพาะ Chunk ที่ค้างเมื่อเน็ตหลุดผ่าน `/api/upload/status`
2. **ป้องกันไฟล์ซ้ำด้วย SHA-256:** ตรวจสอบไฟล์ซ้ำภายในคลังที่ใช้งานอยู่โดยอัตโนมัติ หากอัปโหลดไฟล์เดิมซ้ำจะไม่กินพื้นที่ดิสก์เพิ่ม
3. **เก็บต้นฉบับเต็มคุณภาพ 100% แยกจากพรีวิว:**
   - **ไฟล์ต้นฉบับ (Original):** เก็บแบบ Byte-for-Byte ไม่ลดคุณภาพไว้ใน `STORAGE_ROOT/originals/` และส่งออกเฉพาะเมื่อผู้ใช้กด **"View Original"** หรือ **"Download"**
   - **รูปภาพ:** ใช้ `sharp` (ปรับแนวภาพอัตโนมัติตาม EXIF) สร้างไฟล์ WebP แยกเก็บทันที 2 ขนาด คือ **Grid Thumbnail (~400px)** และ **Lightbox Preview (~1280px)**
   - **วิดีโอ:** ส่งงานเข้า Job Queue (`media_jobs`) ให้ Background Worker (`concurrency = 1`, ใช้ PostgreSQL `FOR UPDATE SKIP LOCKED`) รัน `ffmpeg` สร้าง **ภาพปก WebP (~400px)** และ **วิดีโอพรีวิว 720p H.264/AAC พร้อม `-movflags +faststart`** เพื่อประหยัดแบนด์วิดท์และเล่นได้ทันทีบนเว็บ
4. **HTTP Range Requests (`206 Partial Content`):** รองรับการสตรีมและกดกรอวิดีโอข้ามช่วงเวลาได้ทันทีโดยไม่ต้องโหลดทั้งไฟล์ พร้อม `ETag` (`304 Not Modified`) และ `Content-Disposition` ที่รองรับชื่อไฟล์ภาษาไทยตามมาตรฐาน RFC 5987
5. **เรียงลำดับตามวันที่ถ่ายจริง:** ดึง `DateTimeOriginal` จาก EXIF ด้วย `exifr` (รูปภาพ) และดึง `creation_time` + ขนาดภาพตามแนวหมุนด้วย `ffprobe` (วิดีโอ) หากไม่มีจะ fallback เป็น `uploadedAt`

---

## ฟีเจอร์หลัก

- **Timeline Gallery:** แสดงรูปและวิดีโอแบบ Grid แบ่งกลุ่มตามวัน (`Today`, `Yesterday`, วันที่ถ่ายจริง) พร้อม Infinite Scroll, กรอง `All` / `Photos` / `Videos` / **`Favorites` (รูปที่กดหัวใจ)** และเรียง `Newest` / `Oldest`
- **Upload Manager Drawer:** ลากวางไฟล์ (Drag & Drop) ลงหน้าเว็บได้ทันที แสดงแถบความคืบหน้าแยกแต่ละไฟล์ แจ้งสถานะไฟล์ซ้ำ และกด Retry ต่อจากจุดเดิมได้
- **Lightbox Viewer:** เปิดดูด้วยไฟล์พรีวิวความละเอียดต่ำเสมอ มีปุ่มดูภาพต้นฉบับ (**View Original**), ดาวน์โหลดต้นฉบับ (**Download**), กดหัวใจ (**Favorite**), เพิ่มเข้าอัลบั้ม, ตั้งเป็นปกอัลบั้ม, ย้ายลงถังขยะ, แถบข้อมูล **EXIF/Metadata**, ปุ่มสลับ `PRIVATE`/`DEMO` สำหรับ `ADMIN` และคีย์ลัด (`←`, `→`, `Esc`, `I`, `F`)
- **ระบบอัลบั้ม (Albums) & Multi-Select:** สร้าง/แก้ไข/ลบอัลบั้ม, ตั้งภาพปกอัลบั้ม, เลือกหลายรูปจาก Timeline เพื่อสร้างอัลบั้มใหม่หรือเพิ่มเข้าอัลบั้มที่มีอยู่ และอัปโหลดไฟล์ใหม่เข้าอัลบั้มโดยตรงได้
- **ระบบถังขยะ 30 วัน (`/trash`):** Soft Delete ซ่อนจาก Timeline และอัลบั้ม พร้อมป้ายนับถอยหลังจำนวนวันที่เหลือ (`30 days left`), ปุ่ม **Restore**, **Delete Permanently**, **Empty Trash** และ Worker ลบไฟล์ที่เกิน 30 วันออกจากทั้ง PostgreSQL และดิสก์อัตโนมัติทุกวัน
- **Security Settings (`/settings/security`):** ตั้งค่า/ปิด 2FA (TOTP) ผ่าน Authenticator App และดู/สั่งเพิกถอน Active Sessions ของอุปกรณ์อื่นได้ทันที

---

## ขั้นตอนการติดตั้งและรันบนเครื่อง Local

### สิ่งที่ต้องมีล่วงหน้า
- **Node.js 22+** (ทดสอบแล้วบน Node 24)
- **PostgreSQL 15+** ที่ติดตั้งบนเครื่องจริง
- **`ffmpeg` และ `ffprobe`** ใน `PATH` (สำหรับดึงข้อมูลและแปลงพรีวิววิดีโอ)

### วิธีรันใช้งาน
```bash
# 1. ติดตั้ง Dependencies และ Generate Prisma Client
npm install
npx prisma generate

# 2. สร้างไฟล์ .env จาก .env.example และตั้งค่า DATABASE_URL + สุ่ม APP_ENCRYPTION_KEY (64 hex chars)
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 3. รัน Database Migration
npm run prisma:migrate:dev -- --name init

# 4. สร้างบัญชีผู้ใช้ผ่าน Server CLI (รหัสผ่านอย่างน้อย 12 ตัวอักษร มีทั้งตัวอักษรและตัวเลข)
npm run user:create -- --username admin --role ADMIN
npm run user:create -- --username demo --role DEMO

# 5. สตาร์ทเว็บ Next.js (Terminal แท็บที่ 1)
npm run dev

# 6. สตาร์ท Background Media Worker สำหรับแปลงวิดีโอและเก็บกวาดถังขยะ (Terminal แท็บที่ 2)
npm run worker
```

เปิดใช้งานได้ที่ `http://localhost:3000/login` และตรวจสอบสถานะการเชื่อมต่อฐานข้อมูลที่ `http://localhost:3000/api/health`

### การเปลี่ยนโฟลเดอร์เก็บไฟล์มีเดีย
สามารถเปลี่ยนตำแหน่งเก็บไฟล์ได้ทันทีผ่านตัวแปร `STORAGE_ROOT` ในไฟล์ `.env` (ต้องอยู่นอกโฟลเดอร์ `public/`):
```env
STORAGE_ROOT="D:/my-private-cloud-storage"
```

---

## คำสั่งทดสอบและตรวจสอบคุณภาพโค้ด

```bash
npm test               # รัน Vitest ครบทุกชุดทดสอบ (Auth, Argon2id, TOTP, CSRF, Rate Limit, sharp, ffmpeg, Range Streaming, Trash & RBAC)
npm run typecheck      # ตรวจ TypeScript Strict Mode
npm run lint           # ตรวจ ESLint (รวมกฎห้ามใช้ localStorage / sessionStorage)
npm run build          # ทดสอบ Production Build (output: standalone)
npm run worker:cleanup # สั่งรันเก็บกวาดถังขยะเกิน 30 วันและ Chunk หมดอายุทันที
```

---

## การนำขึ้น Linux Server จริง (Production Deployment)

ดูคู่มือฉบับเต็มพร้อมตัวอย่างคอนฟิกทั้งหมดได้ที่ **[DEPLOY_SECURITY.md](./DEPLOY_SECURITY.md)** ซึ่งครอบคลุม:
- การตั้งค่า **Host PostgreSQL** (`postgresql.conf` และ `pg_hba.conf` ด้วย `scram-sha-256` เฉพาะ `127.0.0.1` และ Docker subnet `172.28.0.0/24`)
- การตั้งค่าไฟร์วอลล์ **UFW** ปิดพอร์ต `5432` และ `3000` จากภายนอก เปิดเฉพาะ `80`, `443`, `SSH`
- การตั้งค่า **Nginx Reverse Proxy (HTTPS)** ที่ปิด buffering เพื่อรองรับ Chunked Upload ไม่จำกัดขนาดไฟล์และ HTTP Range Video Streaming
- การรันด้วย **Docker Compose** (`web` + `worker` แบบ non-root โดยไม่มี PostgreSQL container)
