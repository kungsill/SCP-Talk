# โครงสร้างแบบเว็บก่อน (Web-first)

วันที่: 5 พฤศจิกายน 2569 · สถานะ: วางโครงสร้าง ยังไม่ได้ลงมือเขียนโค้ด

## การตัดสินใจ

ผู้ใช้กำหนดให้ **ใช้งานผ่านเว็บไซต์ได้ก่อน** ส่วนแอป Windows/Android **ทำแค่ตัวเชื่อม** เพื่อพัฒนาต่อภายหลัง เพราะยังไม่มีโทรศัพท์จริงสำหรับทดสอบ

ผลต่อแผน:

- ห้องประชุมระยะ 1 ขึ้นไปทำบนเว็บก่อน ใช้ Go API, ฐานข้อมูล, บัญชี และองค์กรเดิมทั้งหมด
- แอป Flutter ไม่ฝัง media SDK ในรอบนี้ มีแค่ปุ่ม "เข้าประชุมผ่านเว็บ" ที่ส่งผู้ใช้ไปยังเว็บโดยไม่ต้องล็อกอินซ้ำ
- Meeting Lab (`experiments/meeting_spike`) เก็บไว้เป็นหลักฐาน SDK native สำหรับอนาคต ไม่ลบ
- มือถือเข้าประชุมผ่าน Chrome บน Android ได้ทันทีเมื่อมีเครื่อง ไม่ต้องรอแอป native

## ภาพรวมระบบ

```
เบราว์เซอร์ (Chrome/Edge บน Windows, Chrome บน Android)
   │ https://talk.<โดเมน>          │ wss://media.<โดเมน>  + TURN/TLS :443
   ▼                               ▼
 Caddy (TLS) ──► Go server :8080   LiveKit server
                  ├─ /            หน้าเว็บ (ไฟล์ build จาก web/)
                  ├─ /api/v1/...  API เดิม + endpoint ใหม่
                  └─ /ws          realtime เดิม
 แอป Flutter ── ปุ่มเข้าประชุม ──► เปิดเบราว์เซอร์ที่ /handoff#code=...
```

- หน้าเว็บและ API อยู่ **origin เดียวกัน** ไม่ต้องเปิด CORS
- Go เป็นผู้ตรวจสิทธิ์และออก token เข้าห้อง LiveKit อายุสั้น secret ของ LiveKit อยู่ฝั่ง server เท่านั้น
- ในเครื่องพัฒนาใช้ `http://localhost` ซึ่งเบราว์เซอร์ถือว่าปลอดภัยพอให้ใช้ไมค์/กล้อง/แชร์จอ ถ้าเข้าจากเครื่องอื่นใน LAN ต้องเป็น HTTPS

## โครงสร้างโฟลเดอร์

```
web/                              ← ใหม่: เว็บไคลเอนต์
  package.json  vite.config.ts  tsconfig.json  index.html
  src/
    main.tsx
    app/          App.tsx, routes.tsx, Layout.tsx (เมนู/สลับองค์กร)
    lib/api/      client.ts (fetch + refresh), auth.ts, orgs.ts, meetings.ts, types.ts
    lib/session.ts               access token เก็บในหน่วยความจำเท่านั้น
    features/
      auth/       LoginPage, HandoffPage
      meetings/   MeetingsPage, MeetingForm, MeetingDetail, PreJoinPage, RoomPage
    ui/           ปุ่ม ฟอร์ม กล่องข้อความ
    styles/       tokens.css (สีแบรนด์เดียวกับแอป, โหมดมืด)
  e2e/            Playwright: สองเบราว์เซอร์เข้าห้องด้วยอุปกรณ์จำลอง
server/internal/api/
  web.go          ← ใหม่: เสิร์ฟ web/dist, SPA fallback, security headers
  web_auth.go     ← ใหม่: refresh token ใน httpOnly cookie + handoff จากแอป
  meeting_room.go ← ใหม่: POST /meetings/{id}/join ออก token LiveKit
app/lib/ui/meetings_page.dart     ← แก้เล็กน้อย: ปุ่ม "เข้าประชุมผ่านเว็บ"
```

เทคโนโลยีเว็บ: Vite + React + TypeScript + React Router, `livekit-client` และ `@livekit/components-react` สำหรับห้องประชุม (มีตาราง, ปุ่มไมค์/กล้อง/แชร์จอ และจัดการต่อใหม่ให้แล้ว) ทดสอบด้วย Vitest และ Playwright เลือก React แทน Flutter web เพราะ SDK ประชุมฝั่ง JavaScript รองรับเบราว์เซอร์ได้สมบูรณ์ที่สุด และหน้าเว็บโหลดเร็วกว่า

## Endpoint ใหม่ฝั่ง Go

| Endpoint | หน้าที่ | การตรวจสิทธิ์ |
|---|---|---|
| `POST /api/v1/auth/web/login` | ล็อกอินจากเว็บ ส่ง access token ใน body และตั้ง refresh token เป็น cookie `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth/web` | เหมือน login เดิม รวม MFA |
| `POST /api/v1/auth/web/refresh` · `/logout` | ต่ออายุ/ยกเลิก session จาก cookie | ใช้ session table เดิม เพิกถอนได้จากหน้าความปลอดภัย |
| `POST /api/v1/web-handoff` | แอปขอรหัสใช้ครั้งเดียว อายุ 60 วินาที | ต้องล็อกอินในแอป |
| `POST /api/v1/auth/web/handoff` | เว็บแลกรหัสเป็น session ใหม่ | รหัสเก็บเป็น hash, ใช้ได้ครั้งเดียว, ส่งผ่าน `#fragment` ไม่ให้ติด log หรือ Referer |
| `POST /api/v1/meetings/{id}/join` | คืน `{serverUrl, token, expiresAt}` สำหรับ LiveKit | ต้องเป็นผู้เข้าร่วมนัด, ยังเป็นสมาชิกองค์กร, นัดไม่ถูกยกเลิก, อยู่ในช่วง 15 นาทีก่อนเริ่มถึง 30 นาทีหลังจบ |

Token LiveKit: identity = user ID, name = ชื่อแสดง, room = `scp-<meetingId>`, อายุ 10 นาที (ใช้ตอนเข้าห้อง), สิทธิ์ส่งได้เฉพาะ camera/microphone/screen_share ระยะ 2 จึงเพิ่มสิทธิ์โฮสต์และการเตะออกจริงผ่าน LiveKit RoomService

ตั้งค่าใหม่ใน `.env`: `SCP_PUBLIC_URL`, `SCP_WEB_DIR`, `SCP_LIVEKIT_URL`, `SCP_LIVEKIT_KEY`, `SCP_LIVEKIT_SECRET` ถ้าไม่ตั้ง LiveKit เว็บจะแสดง "ยังไม่ได้ตั้งค่าเซิร์ฟเวอร์ประชุม" ตามจริง และ Jitsi connector เดิมยังใช้ได้

Security headers ของหน้าเว็บ: CSP จำกัด script เป็น `'self'` และ connect ไปเฉพาะ origin ตัวเองกับ LiveKit URL, `frame-ancestors 'none'`, `Permissions-Policy: camera=(self), microphone=(self), display-capture=(self)`

## ลำดับลงมือ

| ขั้น | งาน | ผ่านเมื่อ |
|---|---|---|
| W0 | เอกสารนี้ + โครงโฟลเดอร์ `web/` ที่ build ได้ และ Go เสิร์ฟหน้าเว็บได้ | `npm run build` ผ่าน, เปิด `http://localhost:8080/` เห็นหน้าเว็บ, test เดิมยังผ่าน |
| W1 | Server: web auth (cookie), handoff, join token, เสิร์ฟเว็บ | Go tests ครอบคลุมสิทธิ์: ไม่ใช่ผู้เข้าร่วม/ถูกยกเลิก/นอกเวลา/ออกจากองค์กรแล้ว → ปฏิเสธ; handoff ใช้ซ้ำไม่ได้ |
| W2 | เว็บ: ล็อกอิน (รวม MFA), เลือกองค์กร, รายการ/สร้าง/แก้นัด, ประชุมทันที | ทำงานกับ API จริงในเครื่อง ไม่ใช้ข้อมูลปลอม |
| W3 | เว็บ: หน้าเตรียมเข้า (เลือก/ทดสอบไมค์ ลำโพง กล้อง) และห้องประชุม (ตาราง, ปิดเปิด, แชร์จอ, ออก, ต่อใหม่) | สองเบราว์เซอร์คนละบัญชีเห็น/ได้ยินกัน; ไม่อนุญาตอุปกรณ์แล้วยังเข้าห้องแบบไม่มีสื่อได้ |
| W4 | แอป: ปุ่ม "เข้าประชุมผ่านเว็บ" ผ่าน handoff | กดจากแอป Windows แล้วเปิดห้องในเบราว์เซอร์โดยไม่ต้องล็อกอินซ้ำ |
| W5 | ตรวจรับ: Playwright สองเบราว์เซอร์ด้วยอุปกรณ์จำลอง 15 นาที + ทดสอบไมค์/กล้องจริงบนคอม | หลักฐานเฟรม/เสียงเพิ่มขึ้น และหลุดแล้วต่อใหม่ได้ |

หลังจากนี้ฟีเจอร์ระยะ 2–12 ทำบนเว็บก่อนตามลำดับเดิม ส่วนแชต องค์กร และไฟล์ที่มีในแอปแล้วจะทยอยเพิ่มบนเว็บเมื่อจำเป็น โดยใช้ API เดิม

## สิ่งที่ยังต้องมีจากภายนอก

- ใช้ในเครื่อง (localhost) ได้ทันทีโดยใช้ LiveKit ตัวเดียวกับ Meeting Lab
- ใช้จริงข้ามเครือข่ายต้องมีเซิร์ฟเวอร์และโดเมน ใช้ [ชุดตั้งค่าที่เตรียมไว้](../experiments/meeting_spike/deploy/README.md) โดยเพิ่ม route ของหน้าเว็บใน Caddyfile
- โทรศัพท์จริง: เมื่อมีเครื่อง ทดสอบผ่าน Chrome ก่อน แล้วจึงตัดสินใจทำแอป native
