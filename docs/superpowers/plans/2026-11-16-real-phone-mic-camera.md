# ทดสอบไมค์/กล้องบนโทรศัพท์จริงผ่านเว็บ — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ปิดรายการค้างระยะ 0 ข้อ "ไมค์/กล้องบนโทรศัพท์จริง" ด้วยหลักฐานการส่ง/รับสื่อจริงสองทิศทาง ระหว่าง Chrome บนโทรศัพท์ Android จริงกับ Edge บน Windows ผ่านเว็บ SCP Talk และตรวจว่าแชต/ลงเวลา/ไฟล์ใช้บนมือถือจริงได้

**Architecture:** ใช้ stack เว็บเดิม (`tools/start-web-dev.ps1` พอร์ต 8088 + LiveKit ของ Meeting Lab) โทรศัพท์ต่อ USB ใช้ `adb reverse` ให้ Chrome บนมือถือเปิด `http://localhost:8088` (เบราว์เซอร์ถือว่า localhost ปลอดภัย จึงขอไมค์/กล้องได้โดยไม่ต้องมี HTTPS) สัญญาณ LiveKit ผ่าน `ws://127.0.0.1:17880` ที่ reverse ไว้ สื่อไปทาง UDP 192.168.2.25:17882 ใน Wi-Fi เดียวกัน หรือ ICE-TCP 127.0.0.1:17881 ผ่าน reverse (`enable_loopback_candidate: true`) อ่านสถิติฝั่งมือถือผ่าน Chrome DevTools ทาง `adb forward ... localabstract:chrome_devtools_remote`

**Tech Stack:** Go server, React + livekit-client, LiveKit v1.13.11 (Meeting Lab), adb (platform-tools), Playwright `connect_over_cdp`

**Spec:** memory `phase0-pending-items` + `docs/06-phase0-results.md` (รายการค้าง) + `docs/07-web-first-architecture.md` (ทิศทางเว็บก่อน) + `docs/08-core-priorities.md`

## Global Constraints

- อุปกรณ์: Redmi `21061119AG` (selene) Android 13, serial `35aae42e0506`, Chrome `com.android.chrome`
- ไมค์/กล้องเริ่มปิด ผู้ใช้เป็นคนกดเปิดและกดอนุญาตสิทธิ์บนโทรศัพท์เอง ห้ามกดกล่องขออนุญาตแทน
- ใช้ DB ทดสอบ `.local/webdev` พอร์ต 8088 เท่านั้น (8080 มีโปรแกรมอื่นใช้)
- ไม่เพิ่ม firewall rule ไม่แก้ OS trust store ไม่เปิด LiveKit ออก LAN นอกจากที่ config เดิมทำอยู่
- หลักฐานต้องเป็นตัวเลขจากระบบ (bytes/frames เพิ่มขึ้น, track ที่ publish อยู่) คำยืนยันจากผู้ใช้ใช้ได้เฉพาะคุณภาพที่เครื่องวัดไม่ได้ (ได้ยินชัด/เสียงสะท้อน)
- ไม่เก็บภาพ/เสียงจริงลง Git — ภาพหน้าจอเก็บใน `.local/media/`
- ห้ามอ้างว่าผ่าน TURN/TLS ข้ามเครือข่าย ยังรอ VPS + โดเมนจริง

## Review Focus

- ผู้ใช้กด "ไม่อนุญาต" กล้อง/ไมค์บนมือถือ → หน้าเว็บต้องบอกสาเหตุเป็นภาษาไทยและยังเข้าห้องได้ (มีข้อความนี้แล้วบน Windows ต้องตรวจบน Chrome Android) — ตรวจใน Task 2 ขั้น 6
- สลับกล้องหน้า/หลัง หรือปิดจอ/สลับแอปแล้วกลับมา → track ต้องกลับมาหรือแสดงสถานะชัด ไม่ค้างภาพดำเงียบ — Task 2 ขั้น 5
- หน้าจอแคบ 393px แนวตั้ง → แถบปุ่มห้องประชุม/แชตต้องไม่ล้น ไม่ต้องเลื่อนแนวนอน — Task 2 ขั้น 3, Task 3
- ลงเวลาด้วยตำแหน่งจริงจาก GPS → กฎรัศมีต้องใช้ค่าจริงและบอกเมื่อผู้ใช้ไม่ให้สิทธิ์ตำแหน่ง — Task 3 ขั้น 2
- อัปโหลดรูปจากกล้องมือถือ (HEIC/JPEG ขนาดใหญ่) → อัปโหลดและดูตัวอย่างได้ หรือปฏิเสธพร้อมเหตุผล — Task 3 ขั้น 3

---

### Task 1: เปิด stack และให้ Chrome บนมือถือเปิดเว็บได้

**Files:** ไม่แก้โค้ด (ถ้าต้องแก้ ย้ายไป Task 4)

- [ ] **Step 1:** `python tools/meeting_lab.py --reuse-key --webhook http://127.0.0.1:8088/api/v1/media/webhook` (background) — คาดว่าเห็น LiveKit ฟัง 127.0.0.1:17880
- [ ] **Step 2:** `powershell -File tools/start-web-dev.ps1` (background) — คาดว่า `http://localhost:8088/` ตอบ 200
- [ ] **Step 3:** `adb -s 35aae42e0506 reverse tcp:8088 tcp:8088`, `tcp:17880 tcp:17880`, `tcp:17881 tcp:17881` แล้ว `adb reverse --list` เห็นครบสามพอร์ต
- [ ] **Step 4:** `adb shell am start -a android.intent.action.VIEW -d http://localhost:8088/ com.android.chrome` แล้วถ่ายภาพหน้าจอ (`adb exec-out screencap -p`) เห็นหน้าเข้าสู่ระบบ
- [ ] **Step 5:** `adb forward tcp:9333 localabstract:chrome_devtools_remote` แล้ว `curl http://127.0.0.1:9333/json/version` ได้ JSON ของ Chrome Android (ถ้าไม่ได้ ผู้ใช้ต้องเปิด USB debugging ของ Chrome — ปกติเปิดอยู่เมื่อ USB debugging เปิด)

### Task 2: ประชุมสองคนด้วยอุปกรณ์จริง (มือถือ ↔ Windows)

**Files:**
- Create: `tools/verify_phone_meeting.py` — ต่อ CDP ของมือถือ (พอร์ต 9333) และหน้า Edge/Chrome ฝั่ง Windows, อ่าน `RTCPeerConnection.getStats()` สองครั้งห่าง 10 วินาที, เขียน `docs/phase0-real-phone-results.json`

**Interfaces:**
- Produces: `docs/phase0-real-phone-results.json` = `{"device": str, "browser": str, "phone_to_windows": {"audio_bytes_delta": int, "video_frames_delta": int}, "windows_to_phone": {...same}, "ice": {"candidateType": str, "protocol": str}, "user_confirmed": {"heard_phone": bool, "heard_windows": bool, "echo": str}, "verified": bool}`
- `verified` เป็นจริงเมื่อ delta ทั้งสี่ค่า > 0 และผู้ใช้ยืนยันได้ยินทั้งสองทาง

- [ ] **Step 1:** สร้างบัญชีทดสอบสองบัญชีในองค์กรเดียว (`phone-tester`, `pc-tester`) ผ่านหน้าเว็บสมัคร + รหัสเชิญ แล้วนัด "ประชุมทันที" จากฝั่ง PC เชิญ `phone-tester`
- [ ] **Step 2:** PC เข้าห้องจาก Edge, มือถือเข้าห้องเดียวกันจาก Chrome (ผู้ใช้ล็อกอินบนมือถือเองหรือ Claude พิมพ์ผ่าน CDP)
- [ ] **Step 3:** ผู้ใช้กดเปิดไมค์และกล้องบนมือถือ แล้วกดอนุญาต — ถ่ายภาพหน้าจอมือถือ ตรวจแถบปุ่มไม่ล้นจอแนวตั้ง
- [ ] **Step 4:** `python tools/verify_phone_meeting.py` — คาดว่า delta audio/video > 0 ทั้งสองทิศ และพิมพ์ candidateType/protocol; ผู้ใช้ยืนยันว่าได้ยินเสียงทั้งสองฝั่ง และมีเสียงสะท้อนหรือไม่
- [ ] **Step 5:** ผู้ใช้สลับกล้องหน้า/หลัง แล้วกดปุ่ม Home รอ 10 วินาทีกลับเข้า Chrome — รัน verify ซ้ำ บันทึกว่าภาพกลับมาเองหรือไม่
- [ ] **Step 6:** ออกจากห้อง ผู้ใช้ปิดสิทธิ์กล้องของ localhost ใน Chrome (Site settings) แล้วเข้าห้องใหม่ — ตรวจว่าขึ้นข้อความไทยอธิบายและยังเข้าด้วยเสียงได้
- [ ] **Step 7:** Commit `tools/verify_phone_meeting.py` + `docs/phase0-real-phone-results.json`

### Task 3: งานหลักบนมือถือจริง (แชต / ลงเวลา / ไฟล์)

- [ ] **Step 1:** แชต: มือถือส่งข้อความหา PC และ PC ตอบกลับ — เห็น realtime ทั้งสองฝั่งโดยไม่รีเฟรช; ปิดจอมือถือ 30 วินาทีแล้วเปิด ข้อความที่พลาดต้องตามมา
- [ ] **Step 2:** ลงเวลา: ตั้งกฎรัศมีรอบตำแหน่งปัจจุบัน (ผู้ดูแลบน PC) แล้วมือถือกดลงเวลาเข้า — ผู้ใช้อนุญาตตำแหน่ง; ทำซ้ำโดยไม่อนุญาต ต้องขึ้นเหตุผลภาษาไทย
- [ ] **Step 3:** Drive/แชต: อัปโหลดรูปถ่ายจากกล้องมือถือ — ดูตัวอย่างได้ทั้งบนมือถือและ PC
- [ ] **Step 4:** ภาพหน้าจอแต่ละหน้าที่ 393px ไม่มีเลื่อนแนวนอน (`document.documentElement.scrollWidth <= innerWidth` ผ่าน CDP)

### Task 4: แก้ข้อบกพร่องที่พบ (ทำเฉพาะเมื่อ Task 2–3 พบปัญหา)

ต่อปัญหา 1 ข้อ = 1 รอบ TDD:
- [ ] **Step 1:** เขียน test ที่ล้มก่อน (Vitest สำหรับ UI logic ใน `web/src/**/*.test.ts(x)`, Go test ใน `server/internal/**_test.go`, หรือ Playwright ใน `web/e2e/` ที่จำลอง viewport 393×851)
- [ ] **Step 2:** รันให้เห็นว่าล้มด้วยเหตุผลที่ถูก
- [ ] **Step 3:** แก้น้อยที่สุดให้ผ่าน แล้วรัน `npm test`, `npm run build`, `go test ./...`
- [ ] **Step 4:** rebuild ด้วย `tools/start-web-dev.ps1` ทดสอบซ้ำบนมือถือจริง
- [ ] **Step 5:** Commit แยกต่อปัญหา

### Task 5: บันทึกผลและปิดรายการ

- [ ] **Step 1:** เพิ่มหัวข้อ "ไมค์/กล้องบนโทรศัพท์จริง (16 พฤศจิกายน 2569)" ใน `docs/02-work-log.md` และอัปเดตตารางสถานะใน `docs/06-phase0-results.md` ด้วยตัวเลขจริงจาก JSON (ระบุว่าเป็นใน LAN เดียวกัน ไม่ใช่ข้ามเครือข่าย)
- [ ] **Step 2:** ขอ code review (superpowers:requesting-code-review) ของ diff ทั้งหมด แก้ตามที่ยืนยันแล้ว
- [ ] **Step 3:** Commit เอกสาร; อัปเดต memory `phase0-pending-items` ให้เหลือแค่ TURN/TLS ข้ามเครือข่าย
