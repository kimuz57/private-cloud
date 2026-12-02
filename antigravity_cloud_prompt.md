# Master Prompt & Blueprint สำหรับสั่งงาน Antigravity: Private Media Cloud (Next.js Full-Stack)

คัดลอกข้อความตั้งแต่ส่วน **"เริ่ม Prompt สำหรับวางใน Antigravity"** ด้านล่างนี้ไปวางใน Antigravity ได้เลยครับ (หรือบันทึกไฟล์นี้เป็น `SPEC.md` ไว้ในโฟลเดอร์โปรเจกต์แล้วสั่ง Antigravity ให้สร้างตาม `SPEC.md` ทีละเฟส)

---

## เริ่ม Prompt สำหรับวางใน Antigravity

คุณคือ Senior Full-Stack Engineer (Next.js App Router + TypeScript), Cloud Infrastructure Engineer (Linux + Docker + PostgreSQL) และ Application Security Architect

ให้คุณออกแบบและสร้างโปรเจกต์ **Private Personal Media Cloud** (เว็บเก็บรูปภาพและวิดีโอส่วนตัวสไตล์ Google Photos / Apple Photos) แบบ Full-Stack บน Next.js สำหรับรันบน Linux Server ส่วนตัว โดยมีมาตรฐานความปลอดภัยระดับ Production และโครงสร้างโค้ดที่สะอาดเหมาะสำหรับนำไปใช้จริงกับผู้ใช้ 2 คน และนำไปแสดงใน Portfolio

### 1. ข้อกำหนดด้านโครงสร้างและ Tech Stack (ห้ามละเมิด)
- **Framework:** Next.js (App Router, TypeScript, Strict Mode), Tailwind CSS, Lucide Icons
- **Database:** **PostgreSQL ที่ติดตั้งบนเครื่อง Linux จริง (Host Machine) เท่านั้น** — ห้ามใส่ PostgreSQL ไว้ใน `docker-compose.yml` เด็ดขาด ใช้ **Prisma ORM** ในการจัดการ Schema และ Migrations
- **Deployment:** แพ็กเกจแอป Next.js + Media Worker (พร้อม `sharp`, `ffmpeg`, `ffprobe`) ไว้ใน **Docker Container** ที่รันด้วย non-root user (`nextjs`) และเชื่อมต่อกับ PostgreSQL บนเครื่อง Host อย่างปลอดภัย
- **Storage:** เก็บไฟล์มีเดียทั้งหมดไว้นอกโปรเจกต์ (ผ่าน Docker Volume เช่น `/var/data/private-cloud:/app/storage`) **ห้ามเก็บไฟล์รูป/วิดีโอในโฟลเดอร์ `public/` ของ Next.js เด็ดขาด** เพื่อไม่ให้เข้าถึงผ่าน URL ตรงโดยไม่ผ่านการตรวจสิทธิ์
- **Cookie-Only State (ห้ามใช้ `localStorage` / `sessionStorage` เด็ดขาด):** ห้ามเก็บ Token, Session, ข้อมูลผู้ใช้ หรือแม้แต่ Theme preference ลงใน `localStorage` หรือ `sessionStorage` ทุกอย่างต้องจัดการผ่าน **Cookie** เท่านั้น

### 2. มาตรฐานความปลอดภัย (Security First — Priority #1)
1. **Authentication & Session Cookie:**
   - ใช้ Opaque Random Session Token (32+ bytes) เก็บค่า Hash (SHA-256) ไว้ในตาราง `sessions` บน PostgreSQL เพื่อให้สั่งเพิกถอน Session (Revoke/Logout) จากฝั่ง Server ได้ทันที
   - ตั้งค่า Session Cookie เป็น `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`
   - เข้ารหัสรหัสผ่านด้วย **Argon2id** (หรือ `bcrypt` cost >= 12)
   - **ปิดระบบสมัครสมาชิกสาธารณะ (No Public Registration):** ห้ามมีหน้า `/register` ให้สร้าง CLI Script (`scripts/create-user.ts`) สำหรับสร้างบัญชีจากฝั่ง Server เท่านั้น
   - **2FA (TOTP):** รองรับการตั้งค่าและยืนยันตัวตน 2 ชั้นผ่าน Authenticator App (QR Code + 6-digit TOTP)
   - **Brute-Force Protection:** ทำ Rate Limiting ที่ `/api/auth/login` (จำกัดจำนวนครั้งต่อ IP และ Username พร้อม Lockout ชั่วคราว)
   - **Security Headers & CSRF:** ตรวจ `Origin`/`Host` บนทุก Mutating API Route และตั้งค่า `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`
2. **Authenticated Media Serving (กันเดา URL และ Path Traversal):**
   - ทุกไฟล์ (Thumbnail, Preview, Original) ต้องเสิร์ฟผ่าน API Route ที่ตรวจ Session Cookie และสิทธิ์ผู้ใช้ทุกครั้ง (`/api/media/[id]/thumb`, `/api/media/[id]/preview`, `/api/media/[id]/original`)
   - ใช้ UUID เป็นชื่อไฟล์บนดิสก์ (ห้ามใช้ชื่อไฟล์ดิบจากผู้ใช้มาต่อ Path) และตรวจสอบด้วย `path.resolve()` ว่าไฟล์อยู่ภายใต้ `STORAGE_ROOT` เสมอ
   - รองรับ **HTTP Range Requests (`206 Partial Content`)** สำหรับการสตรีมและกดกรอวิดีโอ
3. **RBAC & โครงสร้างรองรับ Demo Account สำหรับ Portfolio:**
   - กำหนด Role ในระบบเป็น 3 ระดับ: `ADMIN`, `MEMBER`, `DEMO`
   - กำหนด `visibilityScope` บนตาราง `media` และ `albums` เป็น `PRIVATE` หรือ `DEMO`
   - `ADMIN` และ `MEMBER` (สำหรับผู้ใช้ 2 คน) สามารถดู อัปโหลด สร้างอัลบั้ม และลบไฟล์ใน `PRIVATE` ร่วมกันได้
   - `DEMO` (สำหรับเปิดให้คนดู Portfolio ในอนาคต) ต้องถูกบังคับระดับ Database Query และ API Middleware ให้เป็น **Read-Only 100%** เห็นเฉพาะไฟล์ที่ `visibilityScope = 'DEMO'` และไม่สามารถอัปโหลด แก้ไข ลบ หรือเข้าถึงไฟล์ `PRIVATE` ได้เด็ดขาด
   - ห้ามมี Public Share Link ที่ไม่ต้องล็อกอินสำหรับไฟล์ `PRIVATE`

### 3. ระบบอัปโหลด ประหยัดแบนด์วิดท์ และประมวลผลวิดีโอ
1. **Chunked / Resumable Upload (ไม่จำกัดขนาดไฟล์):**
   - แบ่งไฟล์ขนาดใหญ่ฝั่ง Client เป็น Chunk ขนาด 5–10 MB แล้วอัปโหลดผ่าน `/api/upload/init`, `/api/upload/chunk`, `/api/upload/complete`
   - ฝั่ง Server ต้องเขียน Chunk ลงดิสก์แบบ Stream (ห้ามโหลดทั้งไฟล์เข้า RAM ของ Node.js)
   - ตรวจสอบชนิดไฟล์จริงด้วย **Magic Bytes** (File Signature) ไม่เชื่อแค่ส่วนขยายไฟล์
   - คำนวณ **SHA-256 Hash** ตอนประกอบไฟล์เสร็จ เพื่อป้องกันการอัปโหลดไฟล์ซ้ำในคลังที่ใช้งานอยู่
2. **การดึงวันที่ถ่ายจริง (EXIF / Metadata):**
   - รูปภาพ: ดึง `DateTimeOriginal` จาก EXIF (เช่น ใช้ `exifr`)
   - วิดีโอ: ดึง `creation_time` จาก Metadata ด้วย `ffprobe`
   - เก็บลงฟิลด์ `takenAt` (หากไม่มีข้อมูล EXIF/Metadata ให้ fallback เป็น `uploadedAt`) และใช้ `takenAt` เป็นเกณฑ์หลักในการเรียงลำดับวันและเวลา
3. **ระบบพรีวิวความละเอียดต่ำ & Background Worker:**
   - **รูปภาพ:** ใช้ `sharp` สร้างไฟล์ WebP 2 ขนาดแยกเก็บไว้ทันทีหลังอัปโหลด คือ Grid Thumbnail (~400px) และ Lightbox Preview (~1280px) โดยจะส่งไฟล์ต้นฉบับ (Original) เฉพาะเมื่อผู้ใช้กดปุ่ม "ดูภาพต้นฉบับ" หรือ "ดาวน์โหลด" เท่านั้น
   - **วิดีโอ:** ใช้ Database-backed Job Queue (`media_jobs` table) ให้ Background Worker (จำกัด `concurrency = 1` เพื่อไม่ให้ CPU ของ Linux Server ทำงานหนักเกินไป) รัน `ffmpeg` เพื่อสร้าง:
     1. ภาพปกวิดีโอ (WebP Thumbnail ~400px)
     2. วิดีโอพรีวิวความละเอียดต่ำ (480p หรือ 720p H.264/AAC พร้อม `-movflags +faststart` เพื่อให้เล่นทันทีบนเว็บ)
   - ระหว่างที่วิดีโอกำลังแปลงไฟล์ ให้แสดงสถานะ `Processing preview...` ใน UI แต่ยังสามารถกดดาวน์โหลดไฟล์ต้นฉบับได้

### 4. ฟีเจอร์หลักและการออกแบบ UI/UX
- **สไตล์ดีไซน์:** คลีน มินิมอล ทันสมัยสไตล์ Apple Photos / Google Photos รองรับ **Dark Mode / Light Mode** (เก็บค่าธีมใน Cookie ไม่ใช่ `localStorage`) และออกแบบแบบ **Mobile-First Responsive**
- **หน้า Timeline Gallery:**
  - แสดงภาพและวิดีโอแบบ Grid แบ่งกลุ่มตามวัน/เดือน (Date Headers) พร้อม Infinite Scroll
  - **Filter:** กรองดู `ทั้งหมด`, `เฉพาะรูปภาพ`, `เฉพาะวิดีโอ`
  - **Sort:** เรียงตามวันและเวลา (`ใหม่ไปเก่า` / `เก่าไปใหม่` ยึดจาก `takenAt`)
- **ระบบอัลบั้ม (Albums):**
  - ตั้งชื่ออัลบั้ม แก้ไขชื่อ และตั้งภาพปกอัลบั้มได้
  - **โหมดเลือกหลายรูปทีหลัง (Multi-Select):** กดเลือกหลายรูป/วิดีโอจากหน้า Timeline แล้วสั่ง "สร้างอัลบั้มใหม่จากรายการที่เลือก" หรือ "เพิ่มเข้าอัลบั้มที่มีอยู่" ได้
  - **โหมดสร้างอัลบั้มแล้วอัปโหลดทันที:** สร้างอัลบั้มใหม่ (หรือเข้าไปในอัลบั้ม) แล้วกดอัปโหลดไฟล์ใหม่เข้าอัลบั้มนั้นโดยตรงได้
- **Lightbox Viewer:**
  - เปิดดูด้วยไฟล์พรีวิวความละเอียดต่ำเสมอ (รูป 1280px WebP / วิดีโอ 480p-720p MP4 แบบ Range Stream)
  - มีปุ่ม **"ดูความละเอียดเต็ม (Original)"**, ปุ่ม **"ดาวน์โหลดไฟล์ต้นฉบับ"**, ปุ่มดูข้อมูล EXIF/Metadata (วันที่ถ่าย, ขนาดไฟล์, ความละเอียด), ปุ่มเพิ่มเข้าอัลบั้ม และปุ่มย้ายลงถังขยะ
- **ระบบถังขยะ 30 วัน (Soft Delete & Auto-Purge):**
  - เมื่อกดลบไฟล์ ให้บันทึก `deletedAt = NOW()` และซ่อนจาก Timeline และอัลบั้มทั้งหมด
  - มีหน้า `/trash` แสดงจำนวนวันที่เหลือก่อนถูกลบถาวร พร้อมปุ่ม **"กู้คืน (Restore)"** และ **"ลบถาวรทันที (Delete Permanently)"**
  - มี Scheduled Cleanup Job รันอัตโนมัติทุกวันเพื่อลบรายการที่อยู่ในถังขยะเกิน 30 วัน ออกจากทั้ง PostgreSQL และลบไฟล์จริงบนดิสก์ (Original + Thumbnail + Preview)
- **Upload Manager Drawer:** รองรับลากวางไฟล์ (Drag & Drop), แสดงคิวอัปโหลดพร้อม Progress Bar แยกแต่ละไฟล์ และรองรับการ Retry หากเน็ตหลุด

### 5. โครงสร้างตารางฐานข้อมูล (PostgreSQL + Prisma)
ออกแบบ Prisma Schema ให้ครอบคลุมตารางหลักดังนี้:
| ตาราง | หน้าที่หลัก |
| :--- | :--- |
| `users` | `id`, `username`, `passwordHash`, `role` (`ADMIN`/`MEMBER`/`DEMO`), `totpSecret`, `totpEnabled`, `createdAt` |
| `sessions` | `id`, `userId`, `tokenHash`, `expiresAt`, `ipAddress`, `userAgent`, `createdAt` |
| `media` | `id`, `uploadedById`, `visibilityScope` (`PRIVATE`/`DEMO`), `type` (`IMAGE`/`VIDEO`), `mimeType`, `originalName`, `sizeBytes`, `sha256Hash`, `width`, `height`, `durationSec`, `takenAt`, `uploadedAt`, `deletedAt`, `originalKey`, `thumbKey`, `previewKey`, `transcodeStatus` |
| `albums` | `id`, `name`, `description`, `visibilityScope`, `coverMediaId`, `createdById`, `createdAt`, `updatedAt` |
| `album_media` | `albumId`, `mediaId`, `addedAt` (Composite Primary Key) |
| `media_jobs` | `id`, `mediaId`, `type` (`VIDEO_TRANSCODE`/`CLEANUP`), `status` (`PENDING`/`PROCESSING`/`DONE`/`FAILED`), `attempts`, `error`, `createdAt`, `updatedAt` |
| `audit_logs` | `id`, `userId`, `action`, `ipAddress`, `metadata`, `createdAt` |

### 6. โครงสร้างโฟลเดอร์เก็บไฟล์บนเครื่อง Linux
```text
/var/data/private-cloud/
├── originals/    # ไฟล์ต้นฉบับ (ตั้งชื่อด้วย UUID)
├── thumbnails/   # รูปย่อ WebP ~400px (ทั้งรูปและปกวิดีโอ)
├── previews/     # รูปพรีวิว ~1280px WebP และวิดีโอพรีวิว 480p/720p MP4
└── chunks/       # พื้นที่พัก Chunk ชั่วคราวระหว่างอัปโหลด (ลบหลังประกอบเสร็จ)
```

### 7. Deployment & Linux Server Hardening (ต้องสร้างไฟล์แนบมาให้ครบ)
1. **`Dockerfile` (Multi-stage build):** ติดตั้ง `ffmpeg`, `libvips`/sharp dependencies, รันด้วย non-root user, รองรับ `output: 'standalone'` ของ Next.js
2. **`docker-compose.yml`:** รันเฉพาะ `web` (Next.js) และ `worker` (Media Transcoder + 30-day Trash Cleanup) — **ไม่มี Container ของ PostgreSQL** โดยตั้งค่า `extra_hosts: ["host.docker.internal:host-gateway"]` เพื่อเชื่อมกับ PostgreSQL บน Host
3. **คู่มือตั้งค่า Server (`DEPLOY_SECURITY.md`):**
   - ตัวอย่างการตั้งค่า PostgreSQL บนเครื่องจริง (`postgresql.conf` และ `pg_hba.conf`) ให้รับการเชื่อมต่อเฉพาะ `127.0.0.1` และ Docker Bridge Gateway IP ด้วย `scram-sha-256` เท่านั้น
   - คำสั่ง `ufw` ปิดพอร์ต `5432` จากภายนอก เปิดเฉพาะ `80`, `443`, `SSH`
   - ตัวอย่าง Nginx Reverse Proxy Config สำหรับ HTTPS Domain ที่รองรับอัปโหลดไฟล์ใหญ่ไม่จำกัด (`client_max_body_size`, ปิด buffering สำหรับ streaming) และส่ง `X-Forwarded-For` / `X-Forwarded-Proto` อย่างถูกต้อง
4. **`README.md` ระดับ Portfolio:** อธิบาย Architecture Diagram, Security Decisions, Bandwidth Optimization Strategy และขั้นตอนการรัน/ทดสอบ

### 8. ลำดับขั้นตอนการทำงาน (ให้ทำทีละเฟสและตรวจความเรียบร้อยก่อนข้ามเฟส)
- **Phase 1:** ตั้งค่าโปรเจกต์ Next.js App Router + TypeScript + Tailwind + Prisma Schema + ระบบ Auth (HttpOnly Cookie, Argon2id, 2FA TOTP, Rate Limit, CLI สร้าง User)
- **Phase 2:** สร้างระบบ Chunked Upload (Magic-byte check, SHA-256 dedupe), EXIF/ffprobe extraction, `sharp` image thumbnail/preview และ Background Worker สำหรับ `ffmpeg` video transcoding
- **Phase 3:** สร้าง Authenticated Media Streaming APIs (ตรวจ Cookie + RBAC + Path Traversal guard + HTTP Range Requests)
- **Phase 4:** สร้าง UI/UX สไตล์ Apple/Google Photos (Dark/Light Mode via Cookie, Timeline แบ่งตามวันที่, Filter รูป/วิดีโอ, Sort วันเวลา, Lightbox ดูพรีวิว/ดูรูปเต็ม/ดาวน์โหลด, Multi-Select สร้างอัลบั้ม และอัปโหลดเข้าอัลบั้มโดยตรง)
- **Phase 5:** สร้างระบบถังขยะ 30 วัน (Soft Delete, หน้า `/trash`, Restore, Permanent Delete, Daily Auto-Purge Worker) และการแยกสิทธิ์ `DEMO` Role สำหรับ Portfolio
- **Phase 6:** สร้าง `Dockerfile`, `docker-compose.yml`, `DEPLOY_SECURITY.md` (Host PostgreSQL + UFW + Nginx HTTPS) และ `README.md` พร้อมตรวจสอบว่าไม่มีการใช้ `localStorage` หรือ `sessionStorage` หลงเหลือในโค้ดแม้แต่จุดเดียว

เริ่มจาก **Phase 1** ก่อนเลย โดยแสดงแผนโครงสร้างโฟลเดอร์ของโปรเจกต์และเริ่มสร้างไฟล์ทีละส่วนครับ
