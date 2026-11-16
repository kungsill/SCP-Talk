# สมุดบันทึกความคืบหน้า — SCP Talk

อัปเดต 4 พฤศจิกายน 2569 · ทำต่อจาก Claude และคำสั่ง “ทำทั้งหมดเลย”

## สถานะปัจจุบัน

ทำฟีเจอร์ที่เหลือในขอบเขตแอปแล้ว และเตรียมส่วนเชื่อมบริการภายนอกตามที่ผู้ใช้เลือก “ยังไม่มี เตรียมระบบตั้งค่าให้” ยังไม่มีบัญชี SMS/Firebase/Jitsi จริง และยังไม่ได้ deploy ไปยังเซิร์ฟเวอร์องค์กร

| ส่วน | ผลล่าสุด |
|---|---|
| Go server | go test ./..., go vet ./..., go build ผ่าน (SQLite) |
| client_core | E2E 10 เคส + crypto unit 2 เคส ผ่าน รวม 12 |
| Flutter UI | widget tests 10 เคสผ่าน |
| วิเคราะห์โค้ด | app และ client_core ไม่มี issues หลังแก้ lint |
| Windows | build Debug/Release สำเร็จ และทดลองเปิด Release ทำงานได้ |
| Android | build debug APK สำเร็จ ยังไม่ได้ทดสอบบนอุปกรณ์จริง |
| PostgreSQL | โค้ด/migration รองรับ แต่ยังไม่ได้รันกับ PostgreSQL จริงรอบนี้ |

ไฟล์ส่งมอบและวิธีใช้: [คู่มือติดตั้งและบริการ](03-setup-and-services.md)

## ฟีเจอร์ที่เพิ่มแล้ว

### จากรอบแรกที่รับต่อ Claude
- ส่งต่อข้อความ รูป และไฟล์ไป 1–20 ห้อง พร้อมตรวจสิทธิ์ทุกห้องใน transaction; สำเนาไฟล์เปิดได้แม้ต้นฉบับถูกดึงกลับ
- ค้นหาเนื้อหาตามสิทธิ์สมาชิก จัดกลุ่มผลตามห้อง เปิดบริบทและไฮไลต์ข้อความ
- DING พร้อมผู้รับ ณ เวลาส่ง, แบนเนอร์เก่ากว่าหน้าประวัติล่าสุด, ยืนยัน/ดูผู้รับ, read barrier และ realtime ack
- แก้ ChatEngine.catchUp ที่คืน Future ตัวเองจาก whenComplete จนซิงก์ค้าง

### จากรอบ “ทำทั้งหมด”
- TOTP MFA: secret ห่อด้วย AES-GCM บน server, ตรวจ replay ของ counter, recovery codes ใช้ครั้งเดียว, หน้าเปิด/ปิด MFA และช่องยืนยันตอน login
- QR login: secret อนุมัติและ secret รับ session แยกกัน อายุสองนาที ใช้ครั้งเดียว ตรวจเซิร์ฟเวอร์/ชื่ออุปกรณ์ก่อนอนุมัติ พร้อมยืนยันรหัสผ่านและ MFA
- ปลดล็อก session ในอุปกรณ์ด้วย local_auth: fingerprint/ใบหน้า/PIN/Windows Hello ตามอุปกรณ์ รองรับล็อกเมื่อเปิดแอปใหม่
- SMS enrollment/login: เบอร์ที่ยืนยันแล้วเท่านั้น, OTP ห้านาที, จำกัด attempts/อัตราส่ง, MFA ยังบังคับ; เตรียม HTTP adapter contract และตัวอย่าง Twilio ไว้แล้ว ยังไม่ส่งจริง
- Push: FCM HTTP v1 ฝั่ง Go, queue/retry/ลบ token ที่ใช้ไม่ได้, ผูก token กับ session; Android native service รับ notification เมื่อแอป background/ปิด และนำทางเมื่อแตะ ไม่ส่งเนื้อหาแชตหรือกุญแจให้ FCM รอตั้งค่าบัญชีจริง
- แชตเข้ารหัส text: AES-256-GCM, nonce ใหม่ทุกข้อความ, AAD ผูกห้อง, กุญแจอยู่ใน OS secure storage แชร์ผ่านช่องทางอื่น ไม่มี plaintext ใน outbox
- ตั้งเวลาลบข้อความใหม่: หนึ่งนาทีถึงเจ็ดวัน/ปิด; API ซ่อนเมื่อหมดอายุ worker ล้าง body/สิทธิ์ไฟล์ทุกห้าวินาที
- ปฏิทินเดือน/เลือกวัน: สร้าง/แก้/ลบกิจกรรมส่วนตัว และรวมการประชุมที่ได้รับเชิญ
- ไฟล์องค์กร: อัปโหลด/ค้นหา/ดาวน์โหลด/เปลี่ยนชื่อ/ลบ ตรวจสมาชิกปัจจุบัน ผู้ส่งหรือ admin จัดการได้
- ตอบกลับ/อ้างอิงใน UI: เมนูข้อความ, preview ใน composer และ bubble, ส่ง replyTo ห้องเดียวกัน
- Jitsi connector: ผู้จัดสร้างชื่อห้องสุ่มในนัดและเปิดเข้าร่วมเสียง/วิดีโอผ่าน browser/แอปประชุม รอตั้งค่า media server ภายนอก

## ผลตรวจสำคัญ

- API tests: MFA/รหัสสำรอง/QR/SMS ป้องกัน replay, QR secret แยกหน้าที่, SMS provider mock และไม่เปิดเผยเบอร์ที่ไม่มีบัญชี, สิทธิ์ปฏิทิน/ไฟล์/ห้องเข้ารหัส, expiry, rollback forward และไฟล์หลัง recall
- Crypto tests: RFC 6238 vector, การห่อ secret, AES-GCM roundtrip, nonce ต่างกัน, กุญแจผิด/ข้อความถูกแก้/ข้ามห้องถอดไม่ได้ และแยกกุญแจตามบัญชี
- Push transport mock: ตรวจไม่ส่งข้อมูลแชต, DING channel, transient retry cap และลบ UNREGISTERED token ไม่มีการติดต่อ Firebase จริง
- Widget tests: login validation, ห้อง/ค้นหา, DING บนมือถือ 390px, highlight, forward, reply, MFA setup, calendar validation และกุญแจสร้างในอุปกรณ์

## การแก้เครื่องมือ build

- ติดตั้ง ATL ให้ Visual Studio 2019 ที่มีอยู่แล้วสำเร็จ
- เพิ่ม app/NuGet.Config เฉพาะโครงการ เพราะ NuGet config ของเครื่องไม่มี source
- เปลี่ยน Gradle wrapper จาก 9.7.1 เป็น 8.12 ตาม Flutter SDK 3.32.5, compile SDK 36, NDK 27.0.12077973
- ปิด Kotlin incremental เพราะ Pub cache บน C: กับโครงการ F: ทำให้ relative-path cache ล้มเหลว
- WindowsApps มี pwsh alias ที่ใช้ไม่ได้ สคริปต์ใช้ Dart/Flutter snapshot โดยตรง และตัด alias ออกจาก PATH เฉพาะ process
- การติดตั้ง VS2022 ถูก automatic approval policy ปฏิเสธ จึงใช้ VS2019 และแยก FCM ไปเป็น Android native ได้ build ผ่านโดยไม่ต้องติดตั้ง VS2022

## ข้อจำกัดที่ต้องรักษาไว้ให้ชัด

- SMS/FCM/วิดีโอเป็นส่วนเชื่อมต่อที่พร้อมตั้งค่า ยังไม่ได้ทดสอบบริการจริงหรือสร้างบัญชี/ค่าใช้จ่าย
- แชตเข้ารหัสรองรับ text/ตอบกลับเท่านั้น ไม่รองรับไฟล์/DING/ส่งต่อ ไม่มี forward secrecy, การหมุนกุญแจ/แจกกุญแจอัตโนมัติ หรือการกู้คืนกุญแจ metadata ยังอยู่บน server
- ข้อความหมดอายุไม่ลบภาพหน้าจอ สำเนาที่ผู้รับบันทึก หรือ backup เก่า
- ปฏิทินยังไม่มี recurrence/ปฏิทินร่วม; Drive ยังไม่มีโฟลเดอร์/version history/public link (อยู่นอกงานรอบนี้)
- Android APK ที่ส่งมอบเป็น debug สำหรับทดสอบ ต้องใช้ signing key ขององค์กรก่อนเผยแพร่จริง
- กล้อง QR และการยืนยันอุปกรณ์ต้องตรวจบน hardware ที่รองรับ; Android จริงและ PostgreSQL ยังไม่ตรวจรอบนี้
- โครงการยังไม่เป็น Git repository ไม่มี commit/remote ในรอบนี้

## ไฟล์และคำสั่งหลัก

- server/: Go API, migrations 0001–0003, binary server/bin/scptalk-server.exe
- client_core/: Dart API/models/engine/secret_chat และ tests
- app/: Flutter Windows/Android พร้อม services และหน้าจอใหม่
- tools/verify.ps1: ตรวจครบทุกชั้น
- tools/build.ps1: build Windows Release และ Android debug ลง dist/<timestamp>/
- tools/start-server.ps1: เริ่ม server และสร้าง secret/config สำหรับ loopback ครั้งแรก
- server/.env.example, app/firebase.example.json: ตัวอย่างตั้งค่าบริการ ไม่มี credentials จริง
- tools/sms_twilio_adapter.py: ตัวอย่าง adapter ที่จะส่ง SMS เฉพาะเมื่อผู้ใช้ตั้งค่าและเรียกใช้งาน

Migration ทำอัตโนมัติเมื่อเริ่ม server ใช้ตารางเพิ่มและคอลัมน์ default เพื่อรักษาข้อมูลเดิม สำรองฐานข้อมูลและไฟล์ก่อนย้ายระบบจริง

## ทดสอบ Android Emulator (4 พฤศจิกายน 2569)
- ติดตั้ง APK ใน Medium_Phone_API_36.0 (emulator-5554) ด้วย adb สำเร็จ
- เปิดแอปและตรวจหน้าล็อกอิน ภาษาไทย/โลโก้แสดงปกติ ไม่พบ fatal error ใน AndroidRuntime/flutter log ที่ตรวจ
- เปิด server รุ่นล่าสุดด้วย tools/start-server.ps1 เฉพาะ loopback 127.0.0.1:8080 ใช้ server/.env.local และข้อมูล server/data/ ไม่ใช้ฐานข้อมูลจริงขององค์กร
- จาก emulator ใช้ http://10.0.2.2:8080 กดทดสอบการเชื่อมต่อแล้วแสดง ✓ SCP Talk v1.0.0 · เปิดรับสมัคร
- เปิดหน้าล็อกอินและตัวจำลองค้างไว้ให้ผู้ใช้ ไม่ได้สร้างบัญชีหรือส่งข้อมูลจริง
- ยังไม่ได้ทดสอบกล้อง/ชีวมิติ/FCM/SMS/วิดีโอจริงบน emulator รอบนี้

## แผนพัฒนารอบถัดไป (4 พฤศจิกายน 2569)
- ผู้ใช้ขอวางแผนทำตามลำดับหลังตรวจเว็บไซต์ DingTalk
- บันทึกแผนใน docs/05-development-roadmap.md ครอบคลุมระยะ 0–12 พร้อม dependencies/เกณฑ์ตรวจรับและรหัสช่องว่าง Meeting
- เริ่มจาก baseline/สำรอง และพิสูจน์ media SDK บน Windows + Android ก่อนพัฒนาห้องประชุมเต็มรูปแบบ
- LiveKit self-hosted เป็นตัวเลือกแรกสำหรับทดลอง ยังไม่ย้ายจาก Jitsi connector จนกว่าจะผ่าน spike จริง
- ลำดับส่งมอบ: Meeting → โทรจากแชต/Push → แชร์จอ/ร่วมประชุม → ปฏิทิน/Drive/บันทึก → AI/Docs → Workflow/AI Table/โมดูลขยาย
- รอบนี้เป็นการจัดทำแผนเท่านั้น ยังไม่ได้เริ่ม implementation ของระยะใหม่ ไม่สร้างบัญชีบริการหรือ deploy

## ลงมือระยะ 0 (5 พฤศจิกายน 2569)

- สำรอง SQLite/storage/config/build เดิม พร้อม integrity check และ SHA256; เก็บจุดย้อนกลับ Git ในเครื่อง `phase0-baseline`
- Regression เดิมผ่าน: Go test/vet/build, client core 12 tests, app 10 widget tests และ analyzer
- แยก Meeting Lab ออกจากแอปหลัก สร้าง Windows Release/Android debug ผ่าน ใช้ LiveKit self-hosted บนเครื่องนี้
- Windows กับ Android emulator เข้าห้องเดียวกัน ส่ง data สองทิศทาง และรับวิดีโอสังเคราะห์พร้อม decoded frames เพิ่มขึ้นได้จริง
- Windows เรียกรายการแหล่งแชร์จอได้ ยังไม่ได้ส่งจอจริง; ทำแบบร่างหน้าจอและคู่มือ setup/reproduce
- ผู้ใช้ให้ใช้ emulator ก่อน ยังรอไมค์/กล้องบน Android จริง การแชร์จอจริง และการทดสอบภายนอกผ่าน TLS/TURN จึงยังไม่ปิดระยะ 0 ครบ
- รายละเอียดและข้อจำกัดอยู่ใน docs/06-phase0-results.md; ยังไม่ได้ผนวก native meeting เข้ากับ SCP Talk หลัก

## ขยายการตรวจรับระยะ 0 (5 พฤศจิกายน 2569)

- เลือกและส่งหน้าต่างภาพทดสอบ Windows → Android ผ่าน TURN สำเร็จ decoded frames เพิ่มขึ้นจริง; หยุดแล้ว Android ได้ track_unsubscribed
- เพิ่ม WSS proxy และ certificate แล็บที่ trust เฉพาะในแอป: TLS 1.3, positive handshake, reject untrusted certificate/hostname mismatch และ WebSocket upgrade ผ่าน
- บังคับ TURN/UDP บน Windows และ Android แล้วรับ data ได้ทั้งสองฝั่ง สถิติ selected candidate ยืนยัน relay; แก้ IP ประกาศและ peer allow list เฉพาะ /32 ของแล็บ
- เพิ่ม Android MediaProjection foreground service/notification และปุ่มหยุดแชร์ แต่ผลล่าสุดยังค้างที่ system consent จึงยังไม่ผ่าน Android → Windows
- พบ ACL ของสำรองเดิมไม่ให้สิทธิ์อ่าน แก้แล้วตรวจ SHA256/กู้ลงฐานชั่วคราวผ่านครบ 23 ตาราง; เพิ่ม snapshot ใหม่ 20261105-094523 และทดสอบ ACL/กู้คืนผ่าน
- เตรียม LiveKit config/Caddyfile/ขั้นตอนตรวจรับภายนอก ยังไม่มี public server/domain/certificate จริงและยังไม่ผ่าน TURN/TLS ข้ามเครือข่าย
- รายงานและผลตัวเลขอัปเดตใน docs/06-phase0-results.md และ phase0-*-results.json; ยังรอโทรศัพท์จริงสำหรับตรวจเสียง/กล้อง

## กู้ตัวจำลองระหว่างตรวจ Android แชร์จอ (5 พฤศจิกายน 2569)

- พบ System UI ANR ที่ single-app screen-share picker; AVD RAM 2 GB เหลือ available ประมาณ 240 MB และ load ประมาณ 60
- เปิด AVD เดิมแบบ cold boot ด้วย RAM 4 GB / 4 cores ใช้ userdata disk เดิม ไม่แก้ OS trust/privacy settings; หลังบูต available ประมาณ 2.9 GB และเชื่อมต่อห้องได้อีกครั้ง
- หลังแอปทำงาน available ยังประมาณ 2.2 GB และ load ลดเหลือประมาณ 0.56 เตรียมให้ผู้ใช้เลือก Share entire screen ผ่าน Android consent เอง
- ผู้ใช้ยืนยันว่ายังไม่มีโทรศัพท์จริง และยังไม่มี media server/domain ภายนอก ให้ใช้ชุดตั้งค่าที่เตรียมไว้ก่อน สองรายการนี้ยังไม่ผ่านตรวจรับจริง
- Android → Windows ยังรอ publication/decoded frames/stop ที่ตรวจได้จริง ไม่นับคำตอบในแชตแทนหลักฐานการส่งสื่อ

## ปิดรายการแชร์จอ Android → Windows (5 พฤศจิกายน 2569)

- ผู้ใช้สั่งให้ทำรายการค้างให้ครบ จึงกดกล่องยินยอม MediaProjection ในตัวจำลองผ่าน adb: เลือก Share entire screen → Share screen ตัวจำลองไม่มีข้อมูลจริง
- Android ส่ง screen_started; Windows decoded frames จาก screenShareVideo เพิ่มจาก 5 เป็น 96 และภาพหน้าจอ Windows แสดงจอ Android จริง (เก็บใน .local/media/phase0-android-share-on-windows.png ไม่รวมใน Git)
- กด Stop sharing แล้ว Windows ได้ track_unsubscribed ในวินาทีเดียวกัน และไม่มี mediaProjection foreground service ค้าง
- verify_meeting_extended.py ให้ android_screen_to_windows verified = true; ผลอยู่ใน docs/phase0-extended-results.json
- ยังเหลือไมค์/กล้องบนโทรศัพท์จริง และทดสอบข้ามเครือข่ายด้วยเซิร์ฟเวอร์/โดเมนจริง รวม TURN/TLS

## เว็บก่อน: ห้องประชุมบนเว็บ W0–W5 (5 พฤศจิกายน 2569)

- ผู้ใช้ปรับทิศทางให้ใช้งานผ่านเว็บก่อน แอปเป็นตัวเชื่อม เพราะยังไม่มีโทรศัพท์จริง; โครงสร้างอยู่ใน docs/07-web-first-architecture.md
- Server: ล็อกอินเว็บด้วย refresh cookie HttpOnly, รหัสส่งต่อจากแอปใช้ครั้งเดียว 60 วินาที, POST /meetings/{id}/join ออก token LiveKit 10 นาทีหลังตรวจสิทธิ์, เสิร์ฟ web/dist พร้อม CSP; Go tests ผ่านทั้งหมด
- Web: web/ (React + TypeScript + LiveKit) ล็อกอิน นัด/แก้/ยกเลิก/ตอบรับ ประชุมทันที หน้าเตรียมเข้า และห้องประชุม; dependencies pin และ npm audit 0
- App: ปุ่ม "เข้าประชุมผ่านเว็บ" ผ่าน ScpApi.webHandoff; analyze/test ของ client_core 12 และ app 10 ผ่าน; ยังไม่ได้ build ลง dist/
- ทดสอบด้วยฐานข้อมูลแยก .local/webdev บนพอร์ต 8088 (8080 มีโปรแกรมอื่นใช้) และ LiveKit ของ Meeting Lab; Playwright 4 กรณีผ่าน รวมเน็ตหลุด/แชร์จอ/คนไม่ได้รับเชิญ/handoff
- รันสองบัญชีต่อเนื่อง 15 นาทีผ่าน เฟรมเพิ่มทุกนาที ~20 fps ทั้งสองทิศทาง; เป็นอุปกรณ์จำลอง ไม่ใช่หลักฐานคุณภาพเสียง/ภาพจริง
- เพิ่มสมัครสมาชิกบนเว็บเหมือนในแอป (ชื่อ อีเมล รหัสผ่าน ยืนยัน รหัสเชิญ) และหน้าเริ่มต้นสร้าง/เข้าร่วมองค์กร ผ่าน POST /auth/web/register; Go test และ Playwright 5 กรณีผ่าน
- ผู้ใช้ทดสอบเองด้วยอุปกรณ์จริงบน Edge: ครั้งแรกเครื่องไม่มีเว็บแคม (Windows เห็นแค่สแกนเนอร์) จึงเพิ่มข้อความบอกสาเหตุ และให้เข้าร่วมด้วยเสียงได้; หลังต่อกล้องแล้วเห็นภาพจริง ไมค์และแชตในห้องใช้งานได้

## ระยะ 2 รอบแรก: โฮสต์ ถอนสิทธิ์ และบันทึกเข้าออก (5 พฤศจิกายน 2569)

- หน้าห้องประชุมเป็นภาษาไทยทั้งหมด แผงผู้เข้าร่วม และแชตที่ไม่ทำข้อความหายเมื่อปิดแผง
- ผู้จัดเป็นโฮสต์: ปิดไมค์ เชิญออก จบประชุมสำหรับทุกคน ผ่าน server เท่านั้น
- ลบออกจากนัด/องค์กร หรือยกเลิกนัด จะตัดออกจากห้องที่กำลังประชุมทันที
- บันทึกเวลาเข้า-ออกจาก LiveKit webhook ที่ตรวจลายเซ็น ผู้จัดดูได้ในหน้านัด; แล็บ LiveKit เพิ่มตัวเลือก --webhook
- Go tests และ Playwright 7 กรณีผ่าน; ยังไม่มีห้องรอ ล็อกห้อง co-host

## ระยะ 2 ครบ และเปลี่ยนลำดับความสำคัญ (5 พฤศจิกายน 2569)

- ห้องรอ ล็อกห้อง โฮสต์ร่วม/โอนผู้จัด สิทธิ์แชร์จอที่ LiveKit บังคับจริง และตัดออกเมื่อเพิกถอน session ที่ใช้เข้าห้อง
- ทดสอบห้าคน 30 นาทีผ่าน (อุปกรณ์จำลองบนเครื่องเดียว); แก้ภาพแชร์จอล้นแถบปุ่มและป้ายภาษาไทยตามที่ผู้ใช้พบ
- ผู้ใช้ยืนยันว่าจุดหลักของ DingTalk ไม่ใช่การประชุม: ลำดับใหม่คือแชต → งานสำนักงาน (อนุมัติ/ลงเวลา/งาน) → เอกสาร/คลังความรู้ ดู docs/08-core-priorities.md
- เริ่ม C1/C2: หน้าแชตบนเว็บ (รายการ, ส่วนตัว/กลุ่ม, realtime ผ่าน /ws, ไฟล์/รูป, ลิงก์ปลอดภัย, ปุ่มประชุมจากแชต) และ server รองรับแก้ไขข้อความ ปักหมุด @กล่าวถึง และสถานะอ่านรายคน

## ต่อเอกสารร่วมและ Wiki (5 พฤศจิกายน 2569)

- ต่อ backend/docs migration ที่ค้างไว้ เพิ่ม /docs, /docs/:id, /wiki, /wiki/:id และเมนูเว็บ
- Tiptap/Yjs แก้พร้อมกันไม่ทับกัน HTTP updates + WebSocket notification และ polling; ทดสอบเน็ตขาด/กลับมา/โหลดใหม่
- ความเห็น อ้างข้อความ ปิดเรื่อง ประวัติรุ่น กู้คืนพร้อมสำรองก่อนกู้ และ export TXT
- ปิดช่องสิทธิ์ผู้สร้างหน้า Wiki ที่ถูกถอดจากพื้นที่; metadata update เป็น transaction ไม่แก้บางส่วนก่อนปฏิเสธ; realtime/notification ไม่ส่งเนื้อหาให้คนหมดสิทธิ์
- ดัชนีค้นหาใช้เนื้อหาที่รวมแล้วและ revision guard ทดสอบค้นเจอข้อความจากทั้งสองคน
- Go test/vet, web build, Vitest 11 tests และ Playwright 3 กรณีผ่าน; ตรวจ desktop/mobile/dark
- ทดสอบบน DB แยก port 8099 สำรองเว็บเดิมก่อน migration ใน .local/backups/web-before-docs-20261105-141752
- รายละเอียด docs/09-documents-and-wiki.md; งานถัดไป D4 ฟอร์ม

## 5 พฤศจิกายน 2569 — D4 ฟอร์มภายในองค์กรบนเว็บ

- เพิ่มตัวสร้างฟอร์ม 6 ชนิดคำถาม ลำดับคำถาม ช่องบังคับ ผู้ตอบทั้งองค์กร/รายคน และสถานะร่าง/เปิด/ปิด/เก็บถาวร
- แยกสิทธิ์ผู้ตอบ/ดูผล/จัดการ ตรวจสมาชิกและการเพิกถอนทุกคำขอ ผู้ตอบดูเฉพาะคำตอบตนเอง
- ใบรับคำตอบ จำกัดส่งครั้งเดียวหรือหลายครั้ง ป้องกันส่งพร้อมกัน/ลองซ้ำ และตรึงคำถามกับนโยบายเมื่อมีคำตอบแล้ว
- ตารางผลลัพธ์แบ่งหน้า CSV ครบทุกแถว รองรับภาษาไทยและป้องกัน formula injection ตรวจข้อมูลฝั่งเซิร์ฟเวอร์ รวมค่าตัวเลขที่ไม่เป็น finite
- Go tests/vet ผ่าน เว็บ build และ Vitest 11 tests ผ่าน Playwright ร่วม Docs/Wiki/Forms ผ่าน 6 tests ตรวจภาพ desktop/mobile แล้ว
- ใช้ DB ทดสอบแยก port 8100 สำรองฐานข้อมูล/ไฟล์/config/binary เดิมที่ .local/backups/web-before-forms-20261105-151628 (integrity ok) แล้วอัปเดตเว็บ port 8088 migration 0013 สำเร็จ
- รายละเอียดและขอบเขตที่ยังไม่รองรับอยู่ที่ docs/10-internal-forms.md; D4 ส่งมอบเฉพาะเว็บ แอป Flutter ยังไม่มีหน้าฟอร์ม

## 16 พฤศจิกายน 2569 — อัปเดตแอป Android ผ่านเซิร์ฟเวอร์ และเว็บแอปหน้าตาเหมือน Android

- **อัปเดตในแอป Android:** เซิร์ฟเวอร์ให้ `GET /api/v1/app/android` และ `/apk` จาก `SCP_APP_DIR` (ค่าเริ่มต้น `./data/app`); แอปตรวจตอนเปิดและจากหน้า ฉัน → "ตรวจสอบอัปเดต" ดาวน์โหลด ตรวจ SHA-256 แล้วเปิดตัวติดตั้ง
- เผยแพร่รุ่นด้วย `.\tools\publish-android.ps1` (build number = จำนวน commit, ตรวจว่า APK มีรหัส build ล่าสุด, เขียน `android.json` ทีหลังสุด) — ใช้รุ่น release ที่เซ็นด้วยกุญแจเดิม 78 MB แทน debug 259 MB
- แก้บั๊กที่เจอบนมือถือจริง: เซสชันที่เซิร์ฟเวอร์ปฏิเสธทำให้แอปค้างหน้าขาวตอนเปิด → ไปหน้าล็อกอิน
- ติดตั้งรุ่น 40 บน Redmi แล้ว; รุ่น 41 วางบนเซิร์ฟเวอร์ทดสอบรอผู้ใช้กดอัปเดต (ยังไม่ได้ยืนยันผลบนเครื่อง)
- **เว็บแอปสำหรับ iPhone/iPad:** ผู้ใช้ไม่มี Mac จึงใช้เว็บ บนจอ ≤ 760 px เว็บมีแถบล่าง แชต · เอกสาร · พื้นที่ทำงาน · รายชื่อ · ฉัน, หน้า `/work` ไอคอนสีเหมือนแอป (องค์กร เฉพาะเจ้าของ/ผู้ดูแล), ปุ่มแบ่ง เอกสาร | ไฟล์ | คลังความรู้, หน้า `/me`
- เพิ่มลงหน้าจอโฮมได้: `manifest.webmanifest`, ไอคอนจากแอป, meta iOS, safe-area — **กล้อง/GPS/แจ้งเตือนบน iPhone ต้องใช้ HTTPS จริง** (ยังไม่มีโดเมน/ใบรับรอง) และยังไม่มี Web Push
- ผลตรวจ: go test ./... ผ่าน; Flutter 40 เทสต์ผ่าน, analyze ไม่มีปัญหา; Playwright 27 เทสต์ผ่าน (เทสต์ประชุมต้องรัน `meeting_lab.py --reuse-key --webhook http://127.0.0.1:8088/api/v1/media/webhook`); vitest 34 ผ่าน
- ค้าง: ระบบสแกนหน้าตอนลงเวลา — แบบอยู่ที่ `docs/superpowers/specs/2026-11-16-attendance-face-scan-design.md` รอผู้ใช้อนุมัติ

## 16 พฤศจิกายน 2569 — นำเข้าบุคลากรจากไฟล์ HR และเข้าสู่ระบบด้วยเลขบัตรประชาชน

- ผู้ใช้เลือก: สร้างบัญชีให้บุคลากร "ทำงานปกติ" ล่วงหน้า ชื่อผู้ใช้ = เลขบัตรประชาชน รหัสผ่านเริ่มต้นใช้ร่วมกัน (แบบ ก: บังคับเปลี่ยนตอนเข้าครั้งแรก หมดอายุใน 14 วัน HRD รีเซ็ตได้) — แบบอยู่ที่ `docs/superpowers/specs/2026-11-16-staff-import-design.md`
- **ไม่เก็บเลขบัตรประชาชน** เก็บเฉพาะ HMAC (`SCP_ID_KEY` หรือ `SCP_JWT_SECRET`) ไม่ลง log/audit/หน้าจอ; ถ้าเปลี่ยนกุญแจนี้ต้องนำเข้าใหม่
- นำเข้าเฉพาะ ชื่อ ตำแหน่ง หน่วยงาน (กลุ่มภารกิจ → ฝ่าย/แผนก → หน่วยงาน) เบอร์ อีเมล — ไม่เอาเงินเดือน บัญชี ที่อยู่ วันเกิด ฯลฯ ไฟล์ xlsx ถูกกันจาก git
- คำสั่ง: `.\tools\import-staff.ps1 -Workbook INFOMATION_PERSON.xlsx -Org <รหัสองค์กร> [-EnvFile <.env ของเซิร์ฟเวอร์>] [-DryRun]` ถามรหัสผ่านเริ่มต้นตอนรัน (หรือ `SCP_STAFF_INITIAL_PASSWORD`) พิมพ์เฉพาะจำนวน; รันซ้ำได้ ไม่รีเซ็ตรหัสที่เปลี่ยนแล้ว
- ทดลองกับสำเนาฐานข้อมูล: 273 คนทำงานปกติ → สร้าง 271, ผูกบัญชีเดิมด้วยอีเมล 1, ข้าม 1 (แถวที่ 10 เลขบัตรผิด checksum ให้ HR ตรวจ), หน่วยงาน 49
- เว็บและแอป Android: ช่อง "เลขบัตรประชาชนหรืออีเมล", หน้าบังคับตั้งรหัสผ่านใหม่; หน้าองค์กรมีปุ่ม "รีเซ็ตรหัสผ่าน" (เฉพาะบัญชีที่นำเข้า เจ้าของ/ผู้ดูแลเท่านั้น); เผยแพร่ Android รุ่น 48
- ผลตรวจ: go test ./... ผ่าน; Flutter 43 ผ่าน; client_core ผ่าน; vitest 34 ผ่าน; Playwright 29 ผ่าน
- นำเข้าจริงแล้วที่เซิร์ฟเวอร์ทดสอบ (8088) องค์กร "โรงพยาบาลสีชมพู" ของบัญชีเจ้าของ: สร้าง 271 บัญชี, ผูกบัญชีเจ้าของเองด้วยอีเมล 1, ข้าม 1 (แถวที่ 10), 49 หน่วยงาน — สำรองฐานข้อมูลก่อนนำเข้าไว้ที่ `.local/backups/before-staff-import-25691116/`

## 16 พฤศจิกายน 2569 — ผู้ดูแลระบบ (superadmin)

- แบบ: `docs/superpowers/specs/2026-11-16-superadmin-design.md` — สิทธิ์ระดับทั้งระบบ ไม่ใช่บทบาทในองค์กร ตั้งได้จากเครื่องเซิร์ฟเวอร์เท่านั้น: `scptalk-server make-superadmin EMAIL` / `revoke-superadmin EMAIL`
- ตั้งให้ นานา (kungsill.15@gmail.com) บนเซิร์ฟเวอร์ทดสอบแล้ว
- หน้า `/admin` "ผู้ดูแลระบบ" (เมนูบนคอม และไอคอนในพื้นที่ทำงานบนมือถือ เห็นเฉพาะ superadmin): ค้นหาทุกบัญชี สถานะ ใช้งาน/ระงับแล้ว/รอเปลี่ยนรหัส; ปุ่มรีเซ็ตรหัสผ่าน (พนักงานนำเข้ากลับเป็นรหัสเริ่มต้นขององค์กร คนอื่นได้รหัสชั่วคราวสุ่ม 10 ตัวแสดงครั้งเดียว ต้องเปลี่ยนทันที หมดอายุ 14 วัน), ระงับ/เปิดใช้ (ตัดออกทุกอุปกรณ์ทันที); แท็บบันทึกการใช้งาน กรองตามประเภทและตามบัญชี
- ทำกับบัญชีตัวเองไม่ได้ (กันพลาดล็อกตัวเอง); ทุกการกระทำลง audit `admin.*`
- ผลตรวจ: go test ./... ผ่าน; vitest 35 ผ่าน; Playwright 30 ผ่าน
