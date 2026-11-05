# โครงสร้างแบบเว็บก่อน (Web-first)

วันที่: 5 พฤศจิกายน 2569 · สถานะ: ทำ W0–W5 แล้ว ทดสอบผ่านบน localhost ด้วยอุปกรณ์จำลองของ Chrome — ดูผลท้ายเอกสาร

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
| `POST /api/v1/auth/web/register` | สมัครสมาชิกจากเว็บ เหมือนแอป (ตาม `SCP_REGISTRATION_MODE`) แล้วตั้ง cookie | rate limit และกฎรหัสผ่านเดิม |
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

## ผลการทำ (5 พฤศจิกายน 2569)

| ขั้น | ผล |
|---|---|
| W0 | `web/` (Vite 7 + React 18 + TypeScript, LiveKit components) build ได้ Go เสิร์ฟหน้าเว็บพร้อม CSP/Permissions-Policy; dependencies pin ตรงรุ่น และ `npm audit` ไม่พบช่องโหว่ |
| W1 | เพิ่ม `web_auth.go`, `meeting_room.go`, `web.go`, migration `0004_web.sql` และ test ใหม่ 5 ชุด: cookie HttpOnly/SameSite, rotate/replay, logout, handoff ใช้ครั้งเดียวและตายเมื่อ session แอปถูกเพิกถอน, token LiveKit (สิทธิ์/อายุ/ห้อง), ไม่ได้รับเชิญ/ออกจากองค์กร/ยกเลิก/นอกเวลาถูกปฏิเสธ, ไฟล์ซ่อนและ path traversal ไม่หลุด |
| W2 | สมัครสมาชิก (รหัสเชิญถ้ามี), สร้าง/เข้าร่วมองค์กร, ล็อกอิน (รองรับ MFA), เลือกองค์กร, รายการประชุม, นัด/แก้ไข/ยกเลิก, ตอบรับ, ประชุมทันที, หน้าจอมือถือไม่ล้นแนวนอน |
| W3 | หน้าเตรียมเข้า (ไมค์/กล้องเริ่มปิด, เลือกอุปกรณ์, ภาพตัวอย่าง) และห้องประชุม (ตาราง, ปิดเปิดไมค์/กล้อง, แชร์จอ, แชต, ออก/เข้าใหม่, เน็ตหลุดแล้วกลับมาเอง) |
| W4 | `ScpApi.webHandoff()` และปุ่ม "เข้าประชุมผ่านเว็บ" ในหน้ารายละเอียดนัดของแอป; analyze/test ของ client_core และ app ผ่าน |
| W5 | Playwright 4 กรณีผ่าน และรันสองบัญชีต่อเนื่อง 15 นาทีผ่าน: เฟรมเพิ่มทุกนาทีทั้งสองทิศทาง (~20 fps) เสียงฝั่งรับยัง live ทุกนาที ดู [ผลตัวเลข](web-phase1-results.json) |

ข้อจำกัดที่ยังเหลือ:

- ผู้ใช้ทดสอบเองบน Edge (Windows) กับเว็บแคมและไมค์จริง: เปิดกล้องเห็นภาพจริง ไมค์ใช้งานได้ และแชตในห้องส่งได้ (บัญชีเดียวในห้อง); ยังไม่ได้ทดสอบสองคนด้วยอุปกรณ์จริง เสียงสะท้อน และข้ามเครือข่าย
- เครื่องที่ไม่มีกล้องเข้าประชุมด้วยเสียงได้ และแสดงสาเหตุชัดเจน (ไม่พบ/ไม่อนุญาต/ถูกโปรแกรมอื่นใช้)
- ยังไม่ได้ทดสอบกรณีผู้ใช้ปฏิเสธสิทธิ์อุปกรณ์แบบอัตโนมัติ
- ยังไม่บันทึกเวลาเข้า/ออกห้องลงฐานข้อมูล มีแค่ audit `meeting.join` และยังไม่มีการเตะคนออกจากห้องทันทีเมื่อถูกถอนสิทธิ์ระหว่างประชุม (ระยะ 2)
- ปุ่มในแถบควบคุมห้องเป็นภาษาอังกฤษตาม LiveKit component ถ้าต้องการภาษาไทยต้องประกอบแถบควบคุมเอง
- ยังไม่ได้ build แอป Windows/Android รุ่นใหม่ลง `dist/`; ปุ่มในแอปผ่าน analyze/test แต่ยังไม่ได้กดจากแอปจริง

## ระยะ 2 รอบแรก: โฮสต์และการเข้าออก (5 พฤศจิกายน 2569)

| ส่วน | ผล |
|---|---|
| หน้าห้องภาษาไทย | ประกอบห้องเองจาก LiveKit components แทน `VideoConference`: ปุ่มไมโครโฟน/กล้อง/แชร์จอ/ผู้เข้าร่วม/แชต/ออกจากห้อง, แผงแชตไทยพร้อมตัวนับข้อความที่ยังไม่อ่าน (แชตรับข้อความตลอดแม้ปิดแผง) |
| โฮสต์ | ผู้จัดเป็นโฮสต์: `POST /meetings/{id}/participants/{uid}/mute`, `/remove`, `POST /meetings/{id}/end` — server ตรวจผู้จัดแล้วเรียก LiveKit RoomService ด้วย admin token อายุ 1 นาที; client ไม่มีสิทธิ์ admin |
| ถอนสิทธิ์ | ลบออกจากนัด, ถูกนำออก/ออกจากองค์กร → ตัดออกจากห้องที่กำลังประชุม; ยกเลิกนัด → ปิดห้อง; จบประชุมแล้วเข้าห้องอีกไม่ได้ (`room_closed_at`) |
| บันทึกเข้าออก | `POST /api/v1/media/webhook` ตรวจ JWT + SHA256 ของ body, กันส่งซ้ำด้วย `media_events`, บันทึกเฉพาะผู้ได้รับเชิญลง `meeting_attendance`; ผู้จัดดูได้ในหน้ารายละเอียดนัด |
| ทดสอบ | Go: LiveKit ปลอมตรวจคำสั่ง mute (เฉพาะไมค์)/remove/delete, ถอนสิทธิ์ 3 ทาง, webhook ปลอม/แก้ body/ส่งซ้ำ/คนนอก; Playwright 7 กรณีผ่านกับ LiveKit จริง รวมโฮสต์ปิดไมค์ เชิญออก เข้าใหม่ จบประชุม และบันทึกเข้าออกจาก webhook จริง |

ตั้งค่า LiveKit ให้ส่ง webhook มาที่ `<SCP_PUBLIC_URL>/api/v1/media/webhook` ด้วย api key เดียวกับ `SCP_LIVEKIT_KEY` ในแล็บใช้ `python tools/meeting_lab.py --reuse-key --webhook http://127.0.0.1:8088/api/v1/media/webhook`

## ระยะ 2 รอบสอง: ห้องรอ ล็อก โฮสต์ร่วม สิทธิ์แชร์จอ (5 พฤศจิกายน 2569)

| ส่วน | ผล |
|---|---|
| ห้องรอ | ตั้งตอนนัดหรือระหว่างประชุม ผู้เข้าร่วมได้ 202 "waiting" แล้วหน้าเว็บถามซ้ำทุก 3 วินาที โฮสต์เห็นแถบแจ้งและรายการรอ อนุญาต/ปฏิเสธได้ (`GET /meetings/{id}/lobby`, `POST /meetings/{id}/lobby/{uid}`) |
| ล็อกห้อง | `PATCH /meetings/{id}/room {locked}` คนที่ไม่ใช่โฮสต์เข้าไม่ได้ (409 meeting_locked) แม้เคยได้รับอนุญาต |
| โฮสต์ร่วม | `POST /meetings/{id}/participants/{uid}/role` (เฉพาะผู้จัด) โฮสต์ร่วมปิดไมค์/เชิญออก/อนุญาต/ตั้งค่าห้องได้ แต่จบประชุม ตั้งโฮสต์ร่วม และโอนผู้จัดไม่ได้; `POST /meetings/{id}/organizer` โอนผู้จัด |
| สิทธิ์แชร์จอ | `screenShare: all/hosts` ใส่ใน `canPublishSources` ของ token และส่ง `UpdateParticipant` ให้คนที่อยู่ในห้อง LiveKit หยุดการแชร์ที่ไม่มีสิทธิ์จริง |
| เพิกถอน session | token LiveKit มี session id ใน metadata; ออกจากระบบ/เพิกถอนอุปกรณ์/เปลี่ยนรหัสผ่าน จะตัดเฉพาะ session นั้นออกจากห้อง |
| ทดสอบ | Go: ห้องรอ ปฏิเสธ นำออกแล้วต้องรอใหม่ คนนอกองค์กร ล็อก โฮสต์ร่วม สิทธิ์แชร์จอ โอนผู้จัด เพิกถอน session ถูกตัว; Playwright 10 กรณีผ่าน รวมห้าคนพร้อมกัน |


ทดสอบนำร่องห้าคน 30 นาที (5 พ.ย. 2569): ทุกคนเปิดกล้อง/ไมค์จำลองของ Chrome บนเครื่องเดียว ตรวจทุกนาทีครบ 30 รอบ ทุกคนได้รับภาพจาก 4 คนที่เหลือ (เฟรมเพิ่มขึ้น) และเสียง 4 สายที่ live ผ่านทั้งหมด (`.local/webdev/pilot-5x30.log`) เป็นเครื่องเดียว ไม่ใช่หลักฐานคุณภาพเครือข่ายจริง

ผู้ใช้ทดสอบแชร์จอจริงบน Edge: ภาพส่งถึงอีกฝั่ง พบภาพจอกว้างล้นใต้แถบปุ่มและป้าย "'s screen" ภาษาอังกฤษ แก้ด้วยกรอบภาพไทยของเราเองและจำกัดความสูง layout; test ตรวจที่ 1910×900 แล้ว
