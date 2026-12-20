# NAKORN TRANG MAHOS TRAINING ONLINE (v5.6.0 — Neo-Arena Edition, Phase 2.6)

ระบบฝึกสอนและวิเคราะห์หมากฮอสไทยออนไลน์แบบ Real-Time Collaborative PWA
ทำงานบน **Cloudflare Workers + Static Assets + SQLite Durable Objects**

## โครงสร้างโปรเจกต์ (Modular ES Modules — Zero Build Step)
- `wrangler.jsonc` / `package.json` — ตั้งค่า Cloudflare Worker, Static Assets, SQLite Durable Object (`MahosRoom`) และ Unit Tests (`npm test`)
- `src/worker.js` — เซิร์ฟเวอร์ห้องฝึกซ้อมออนไลน์ WebSocket (Split Storage กันเพดาน 128 KB, Auto-Cleanup TTL 72 ชม., Rate Limiting, โอนสิทธิ์/รับช่วงสิทธิ์ Host, แก้ชื่อเรียลไทม์, นาฬิกาฝั่งเซิร์ฟเวอร์)
- `public/mahos-core.js` — เครื่องยนต์กติกาหมากฮอสไทย (`@mahos/core`) ใช้ร่วมกันทั้งฝั่งหน้าเว็บและเซิร์ฟเวอร์ + ตัวอ่าน-เขียน TXT v2.0 & TXT v1.0
- `public/index.html` + `public/styles.css` — หน้าปกและห้องซ้อมสไตล์ Neo-Arena (มุมมองตรง 90° พร้อมเลขช่อง 1–32, แถบไอคอนด่วน, บันทึกการเดินแยกฝ่าย A/B)
- `public/manifest.json` + `public/sw.js` + `public/icons/*.png` (+ `public/icon.svg` ถ้ามี) — รองรับติดตั้งลงหน้าจอโฮม (PWA) และฝึกออฟไลน์
- `public/js/` — โมดูลหน้าเว็บแยกสัดส่วน (`state.js`, `audio.js`, `qr.js`, `board.js`, `ws.js`, `modals.js`, `app.js`)
- `tests/core.test.mjs` — ชุดทดสอบกติกาอัตโนมัติครบทั้ง TC-01 ถึง TC-08, TXT v2.0/v1.0 และการแก้ไข v5.6
- `tests/worker.test.mjs` — ชุดทดสอบเซิร์ฟเวอร์ห้องออนไลน์ (ความปลอดภัย, โหมดแข่งขัน, การย้อน/ส่งซ้ำตาเดิน, TTL ฯลฯ) รันบน Node ได้เลยไม่ต้องติดตั้งอะไรเพิ่ม
- `public/js/report.js` — ตัวรายงานข้อผิดพลาดจากเครื่องผู้ใช้ (สคริปต์ธรรมดา โหลดก่อน `app.js`) ส่งไป `POST /api/report` แล้วเซิร์ฟเวอร์บันทึกลง Cloudflare Workers Logs (`tag = client_report`) ไม่มีชื่อ/token/IP
- `CHANGELOG-v5.6.md` — รายการเปลี่ยนแปลง v5.6 และ v5.7

## ดูรายงานข้อผิดพลาดจากเครื่องนักเรียน (v5.7)
Cloudflare dashboard → Workers & Pages → `nakorn-trang-mahos` → แท็บ **Observability** → ค้นหา `client_report` (หรือเพิ่มตัวกรอง `tag` = `client_report`) เลือกช่วงเวลาเป็นช่วงคาบเรียน กดแต่ละแถวเพื่อดู `kind`, `msg`, `role`, `room`, `appVersion`, `dev.ua` ฯลฯ ระดับ error = แอปพัง, warn = การเชื่อมต่อมีปัญหา

## คำสั่งที่ใช้บ่อย
- `npm test` — รันชุดทดสอบทั้งหมด (Node 20+)
- `npx wrangler dev` — ทดลองบนเครื่อง
- `npx wrangler deploy` — ขึ้นระบบจริง
- เลขเวอร์ชันแอปแก้ที่เดียว: `APP_VERSION` ใน `public/mahos-core.js`

## Club athlete records (v5.18, Phase 3)
- Store: Durable Object `ClubStore` (`src/club.js`, binding `CLUB_STORE`, one instance named `club`). No D1 database or dashboard setup needed.
- Teacher: hub → "👥 นักกีฬาของชมรม". First time, a one-time 24-character setup code (given privately; only its SHA-256 is in `src/club.js`) sets the teacher password and is then retired. The server shows the teacher its own recovery code once (stored as a hash); it resets a forgotten password and is replaced on each use or from "🔑 รหัสกู้คืนใหม่".
- Students: hub → "🔗 เชื่อมกับชมรม (PIN)". A PIN works only after the teacher records the parent's consent. Linked devices send their training record (games, reviews, puzzle practice, daily set, homework) every few minutes; they cannot read anything back.
- Only teacher sessions can read records. Deleting an athlete removes the profile, PIN, linked devices and all records.
