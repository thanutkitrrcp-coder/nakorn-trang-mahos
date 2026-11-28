# NAKORN TRANG MAHOS TRAINING ONLINE (v5.3)

ระบบฝึกสอนและวิเคราะห์หมากฮอสไทยออนไลน์แบบ Real-Time PWA
ทำงานบน **Cloudflare Workers + Static Assets + SQLite Durable Objects** (รองรับแผน Free 0 บาท)

## โครงสร้างโปรเจกต์
- `wrangler.jsonc` — ตั้งค่า Cloudflare Worker, Static Assets และ SQLite Durable Object (`MahosRoom`)
- `package.json` — ตั้งค่าแพ็กเกจและสคริปต์ Deploy
- `src/worker.js` — เซิร์ฟเวอร์ห้องฝึกซ้อมออนไลน์ WebSocket, นาฬิกาฝั่งเซิร์ฟเวอร์ และตรวจสอบกติกา Authoritative
- `public/mahos-core.js` — เครื่องยนต์กติกาหมากฮอสไทย (`@mahos/core`) ใช้ร่วมกันทั้งหน้าเว็บและเซิร์ฟเวอร์
- `public/index.html` — หน้าแอปหลัก (Hub, กระดาน 2 สถานะ Live/Coach, เสียงไม้, ธีมมืด/สว่าง, TXT v2.0/v1.0)
