# NAKORN TRANG MAHOS TRAINING ONLINE (v5.5.0 — Neo-Arena Edition)

ระบบฝึกสอนและวิเคราะห์หมากฮอสไทยออนไลน์แบบ Real-Time Collaborative PWA
ทำงานบน **Cloudflare Workers + Static Assets + SQLite Durable Objects**

## โครงสร้างโปรเจกต์ (Modular ES Modules — Zero Build Step)
- `wrangler.jsonc` / `package.json` — ตั้งค่า Cloudflare Worker, Static Assets, SQLite Durable Object (`MahosRoom`) และ Unit Tests (`npm test`)
- `src/worker.js` — เซิร์ฟเวอร์ห้องฝึกซ้อมออนไลน์ WebSocket (Split Storage กันเพดาน 128 KB, Auto-Cleanup TTL 72 ชม., Rate Limiting, โอนสิทธิ์/รับช่วงสิทธิ์ Host, แก้ชื่อเรียลไทม์, นาฬิกาฝั่งเซิร์ฟเวอร์)
- `public/mahos-core.js` — เครื่องยนต์กติกาหมากฮอสไทย (`@mahos/core`) ใช้ร่วมกันทั้งฝั่งหน้าเว็บและเซิร์ฟเวอร์ + ตัวอ่าน-เขียน TXT v2.0 & TXT v1.0
- `public/index.html` + `public/styles.css` — หน้าปกและห้องซ้อมสไตล์ Neo-Arena (มุมมองตรง 90° พร้อมเลขช่อง 1–32, แถบไอคอนด่วน, บันทึกการเดินแยกฝ่าย A/B)
- `public/manifest.json` + `public/sw.js` + `public/icon.svg` — รองรับติดตั้งลงหน้าจอโฮม (PWA) และฝึกออฟไลน์
- `public/js/` — โมดูลหน้าเว็บแยกสัดส่วน (`state.js`, `audio.js`, `qr.js`, `board.js`, `ws.js`, `modals.js`, `app.js`)
- `tests/core.test.mjs` — ชุดทดสอบกติกาอัตโนมัติครบทั้ง TC-01 ถึง TC-08 และ TXT v2.0/v1.0
