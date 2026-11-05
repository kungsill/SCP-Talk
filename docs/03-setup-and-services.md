https://www.dingtalk.io/# ติดตั้ง ทดสอบ และตั้งค่าบริการ SCP Talk

## ไฟล์ส่งมอบ

- `dist/SCP-Talk-Windows.zip`: รุ่น Windows Release แตก ZIP แล้วเปิด `scp_talk.exe` โดยเก็บ DLL และโฟลเดอร์ data ไว้ด้วยกัน
- `dist/SCP-Talk-Android-debug.apk`: APK สำหรับทดสอบ ลงนามด้วย debug key ไม่ใช่รุ่นเผยแพร่บน Play Store
- `dist/SCP-Talk-Server.zip`: เซิร์ฟเวอร์ Windows พร้อมสคริปต์เริ่มใช้งานและตัวอย่าง config
- `dist/SHA256SUMS.txt`: checksum ของไฟล์ส่งมอบ

Windows ผ่านการ build และทดลองเปิดโปรแกรมแล้ว ส่วน Android ผ่านการ build แต่ยังไม่ได้ทดสอบบนอุปกรณ์จริง กล้องสแกน QR, Windows Hello/ชีวมิติ และ Push ต้องตรวจบนเครื่องที่รองรับอีกครั้ง

## เริ่มเซิร์ฟเวอร์ในเครื่อง

จากโฟลเดอร์โครงการ หรือจาก ZIP เซิร์ฟเวอร์ที่แตกแล้ว:

```powershell
.\tools\start-server.ps1
```

ครั้งแรกสคริปต์สร้าง `server/.env.local` พร้อม JWT secret แบบสุ่ม ใช้ SQLite และรับเฉพาะ `127.0.0.1:8080` เปิดรับสมัครเพื่อสร้างบัญชีและองค์กรแรก จากนั้นเปิดแอป Windows และใส่ `http://127.0.0.1:8080` ในช่องเซิร์ฟเวอร์

หลังสร้างบัญชีเจ้าของและองค์กรแล้ว เปลี่ยน `SCP_REGISTRATION_MODE=invite` ใน config และเริ่มเซิร์ฟเวอร์ใหม่ บัญชีเดิมล็อกอินได้ตามปกติ สมาชิกใหม่ใช้รหัสเชิญ

ข้อมูลอยู่ใน `server/data/` ต้องสำรองฐานข้อมูลและไฟล์พร้อมกัน เก็บ config และ JWT secret ไว้ด้วย: secret นี้ใช้ห่อกุญแจ MFA ที่เซิร์ฟเวอร์เก็บ การเปลี่ยนโดยไม่มีแผนย้ายข้อมูลจะทำให้ MFA เดิมใช้ไม่ได้

ใช้ config ที่ระบุเองได้:

```powershell
.\tools\start-server.ps1 -Config .\server\.env.local
```

สำหรับใช้งานข้ามเครื่อง ตั้ง `SCP_ADDR` ให้เหมาะกับระบบเครือข่าย และเปิด HTTPS ผ่าน `SCP_TLS_CERT`/`SCP_TLS_KEY` หรือ reverse proxy แอป Android ใช้ hostname/IP ของเครื่องเซิร์ฟเวอร์; `127.0.0.1` บนโทรศัพท์หมายถึงโทรศัพท์เอง ใน Android emulator ใช้ `10.0.2.2` เพื่อเข้าถึง host

รุ่นทดสอบอนุญาต HTTP เพื่อทดสอบใน LAN; การใช้บัญชีจริงควรผ่าน HTTPS เพื่อป้องกันรหัสผ่าน รหัส OTP และข้อมูล QR ระหว่างทาง

## MFA, QR และการปลดล็อกอุปกรณ์

- MFA: ฉัน → ความปลอดภัยบัญชี → เริ่มเปิด MFA → สแกนด้วยแอป Authenticator → ยืนยันรหัส → บันทึกรหัสสำรอง รหัสสำรองแต่ละตัวใช้ได้ครั้งเดียวและแสดงครั้งเดียว
- ล็อกอินด้วย QR: ใส่เซิร์ฟเวอร์บนเครื่องใหม่ → เข้าสู่ระบบด้วย QR → บนอุปกรณ์ที่ล็อกอินแล้วเปิด ฉัน → ความปลอดภัยบัญชี → อนุมัติเข้าสู่ระบบด้วย QR → สแกนหรือวางข้อมูล → ตรวจชื่ออุปกรณ์ → ยืนยันรหัสผ่านและ MFA หากเปิดไว้
- QR ใช้ได้สองนาทีและรับ session ได้ครั้งเดียว ข้อมูลอนุมัติใน QR แยกจาก secret ที่เครื่องใหม่ใช้รับ session
- เปิด “ปลดล็อกแอปด้วยระบบอุปกรณ์” เพื่อขอ fingerprint/ใบหน้า/PIN/Windows Hello ตามความสามารถของอุปกรณ์ เมื่อเปิดแอปใหม่ ตัวเลือกนี้เป็นการปลดล็อก session ที่เก็บไว้ในอุปกรณ์ ไม่ใช่ MFA ฝั่งเซิร์ฟเวอร์

## SMS: เตรียมแล้ว รอผู้ให้บริการและบัญชีจริง

ตั้งค่าบน server โดยเริ่มจาก `server/.env.example`:

```dotenv
SCP_SMS_URL=https://your-sms-adapter.example/sms
SCP_SMS_TOKEN=YOUR_PRIVATE_ADAPTER_TOKEN
```

เซิร์ฟเวอร์ส่ง `POST` พร้อม `Authorization: Bearer <token>` และ JSON `{"to":"+66812345678","message":"ข้อความรหัสยืนยัน"}`; adapter ตอบ 2xx เมื่อผู้ให้บริการรับคำขอ ไม่มีรหัส OTP ใน log

มีตัวอย่าง adapter สำหรับ Twilio ที่ `tools/sms_twilio_adapter.py` ใช้ Python standard library ไม่ต้องติดตั้งแพ็กเกจ ตั้ง environment ของ process: `SCP_SMS_TOKEN`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` แล้วเรียก:

```powershell
python .\tools\sms_twilio_adapter.py
```

adapter รับเฉพาะ loopback `127.0.0.1:8091` จึงตั้ง `SCP_SMS_URL=http://127.0.0.1:8091/sms` ได้เมื่อรันบนเครื่องเดียวกัน ยังไม่ได้ส่ง SMS จริงหรือเชื่อมบัญชีที่มีค่าใช้จ่าย

ยืนยันเบอร์ที่ ฉัน → ความปลอดภัยบัญชี ก่อนใช้ SMS login ต้องใช้รูปแบบสากล เช่น `+66812345678` รหัสมีอายุห้านาที จำกัดจำนวนครั้ง และ MFA เดิมยังบังคับใช้ร่วมกับ SMS

อ้างอิง API: [Twilio Messages](https://www.twilio.com/docs/messaging/api/message-resource)

## Push เมื่อปิดแอป: เตรียม FCM HTTP v1 และ Android native แล้ว

1. สร้าง Firebase project และลงทะเบียน Android package `th.scp.talk`
2. เปิด Firebase Cloud Messaging API และสร้าง service account ที่มีสิทธิ์ส่งข้อความ
3. เก็บ service account JSON บนเซิร์ฟเวอร์ ตั้ง `SCP_FCM_PROJECT` และ `SCP_FCM_CREDENTIALS` เป็น project ID และ path ของไฟล์ ห้ามใส่ service account ใน APK หรือ ZIP แอป
4. คัดลอก `app/firebase.example.json` เป็น `app/firebase.local.json` และใส่ public Firebase app options ทั้งสี่ค่า ได้แก่ API key, app ID, sender ID และ project ID
5. Build Android ใหม่พร้อมค่าจริง:

```powershell
.\tools\build.ps1 -Target android -FirebaseConfig .\app\firebase.local.json
```

APK ที่ส่งมอบรอบนี้ไม่ได้ฝังค่า Firebase จริง จึงยังไม่รับ FCM เมื่อปิดแอป การแจ้งเตือนระหว่างเปิดแอปยังใช้ WebSocket และ local notifications ตามเดิม

แอปลงทะเบียน token ผูกกับ session, อัปเดต token และลบเมื่อ logout เซิร์ฟเวอร์ไม่ส่งให้ session ที่ถูกเพิกถอน มี queue และ retry สูงสุดห้าครั้ง ลบ token ที่ FCM ตอบว่า unregistered

Push ส่งข้อความทั่วไปว่า “คุณมีข้อความใหม่” พร้อม ID สำหรับนำทาง ไม่ส่งเนื้อหาแชต ชื่อผู้ป่วย หรือกุญแจเข้ารหัสให้ Firebase ช่อง DING ใช้ priority สูงและ notification channel แยก แต่เสียง/การแสดงผลขึ้นกับสิทธิ์และ DND ของเครื่อง

FCM Android ใช้ native service จึงไม่มี dependency Firebase Desktop บน Windows ยังไม่ได้ตรวจ closed-app delivery จริงเพราะไม่มี Firebase project/อุปกรณ์ทดสอบ

อ้างอิง: [FCM HTTP v1](https://firebase.google.com/docs/cloud-messaging/send/v1-api), [Android FCM client](https://firebase.google.com/docs/cloud-messaging/android/get-started)

## ห้องประชุมบนเว็บ (LiveKit)

ห้องประชุมหลักทำงานบนเว็บ SCP Talk ที่ Go server เสิร์ฟเอง ดู [โครงสร้างแบบเว็บก่อน](07-web-first-architecture.md) และ [web/README.md](../web/README.md)

- ทดลองในเครื่อง: เปิด `python tools/meeting_lab.py --reuse-key` แล้วรัน `powershell -File tools/start-web-dev.ps1` เปิด <http://localhost:8088/> สคริปต์นี้ใช้ฐานข้อมูลทดสอบแยกใน `.local/webdev` ไม่แตะ `server/data`
- ตั้งค่าจริง: `SCP_PUBLIC_URL`, `SCP_WEB_DIR` (โฟลเดอร์ `web/dist` ที่ build แล้ว), `SCP_LIVEKIT_URL` (`wss://`), `SCP_LIVEKIT_KEY`, `SCP_LIVEKIT_SECRET` (32 ตัวอักษรขึ้นไป) และ `SCP_TRUST_PROXY=true` เมื่ออยู่หลัง Caddy เว็บต้องเป็น HTTPS เบราว์เซอร์จึงจะให้ใช้ไมค์/กล้อง
- server ออก token เข้าห้องอายุ 10 นาทีให้เฉพาะผู้เข้าร่วมนัดที่ยังเป็นสมาชิกองค์กร นัดไม่ถูกยกเลิก และอยู่ในช่วง 15 นาทีก่อนเริ่มถึง 30 นาทีหลังจบ secret ของ LiveKit ไม่ส่งไปที่เบราว์เซอร์หรือแอป
- แอปมีปุ่ม "เข้าประชุมผ่านเว็บ" เมื่อ server ตั้งค่า LiveKit แล้ว ปุ่มขอรหัสใช้ครั้งเดียวอายุ 60 วินาที แล้วเปิดเบราว์เซอร์เข้าห้องโดยไม่ต้องล็อกอินซ้ำ
- ถ้ายังไม่ตั้ง LiveKit หน้าเว็บจะแจ้งว่ายังไม่ได้ตั้งค่าเซิร์ฟเวอร์ประชุม และแอปยังใช้ Jitsi connector ด้านล่างได้ตามเดิม

## ประชุมเสียง/วิดีโอ: เตรียมเชื่อม Jitsi ขององค์กรแล้ว

ตั้ง `SCP_VIDEO_URL=https://meet.your-organization.example` บน server จากนั้นผู้จัดเปิดรายละเอียดนัด → สร้างห้องประชุมเสียง/วิดีโอ ระบบสร้างชื่อห้องแบบสุ่มและบันทึกไว้ในนัด กดเข้าร่วมเพื่อเปิดห้องใน browser/แอปประชุม

ส่วนนี้เป็น connector ไปยัง Jitsi ไม่ได้ติดตั้ง media server, TURN, TLS หรือระบบ moderator ให้เอง ผู้ดูแล Jitsi ต้องตั้ง authentication/lobby และสิทธิ์เข้าห้องตามนโยบายองค์กรด้วย ลิงก์ห้องเป็นข้อมูลที่ควรให้เฉพาะผู้ร่วมประชุม การตรวจสิทธิ์นัดใน SCP Talk ไม่ได้แทนระบบอนุญาตของ Jitsi

อ้างอิง: [Jitsi Handbook](https://jitsi.github.io/handbook/)

## แชตเข้ารหัสและข้อความหมดอายุ

ปุ่มแม่กุญแจในหน้ารายการแชตสร้างกลุ่มเข้ารหัส ผู้สร้างมีกุญแจใหม่ใน OS secure storage เปิดข้อมูลห้อง → กุญแจแชตเข้ารหัส เพื่อส่งกุญแจผ่านช่องทางอื่น สมาชิกนำเข้ากุญแจเดียวกันและตรวจสอบกันนอกแอป

- ใช้ AES-256-GCM พร้อม nonce ใหม่ทุกข้อความ และผูก ciphertext กับ ID ห้อง
- กุญแจไม่ส่งเข้า API, ไม่เก็บใน SharedPreferences และไม่ใส่ plaintext ใน outbox
- รองรับข้อความ text และตอบกลับ ไม่รองรับไฟล์, DING หรือส่งต่อในห้องเข้ารหัส; ห้องปกติยังใช้ฟีเจอร์เหล่านี้ได้
- เซิร์ฟเวอร์ยังเห็นสมาชิก ชื่อห้อง และเวลาส่ง ไม่มี forward secrecy, ระบบแจก/หมุนกุญแจอัตโนมัติ หรือการกู้คืนกุญแจ หากสมาชิกเปลี่ยนควรสร้างห้องและกุญแจใหม่
- กำหนดเวลาลบข้อความใหม่ในข้อมูลห้องได้หนึ่งนาทีถึงเจ็ดวัน หรือปิด; ห้องเข้ารหัสเริ่มต้นหนึ่งวัน ข้อความเดิมไม่เปลี่ยนอายุย้อนหลัง
- API ซ่อนเนื้อหาเมื่อหมดอายุทันที และ worker ล้าง body/สิทธิ์ไฟล์ทุกห้าวินาที client ซ่อนเมื่อถึงเวลา ทั้งนี้ไม่ลบสำเนาที่ผู้รับบันทึก ภาพหน้าจอ หรือ backup เก่า

## ปฏิทินและไฟล์องค์กร

แท็บการประชุม → ปุ่มปฏิทิน: ดูเดือน/เลือกวัน สร้าง แก้ไข และลบกิจกรรมส่วนตัว รวมการประชุมที่ได้รับเชิญ ยังไม่มี recurrence, ปฏิทินร่วม หรือเชื่อม Google/Outlook

ฉัน → ไฟล์องค์กร: อัปโหลด ดาวน์โหลด ค้นหา เปลี่ยนชื่อ และลบ สมาชิกปัจจุบันเห็นไฟล์ร่วมกัน ผู้ส่งหรือ admin/owner จัดการชื่อและลบได้ แสดงสูงสุด 500 ผลลัพธ์ ยังไม่มี folder tree, version history หรือ public share link

## คำสั่งตรวจและสร้างไฟล์ซ้ำ

```powershell
.\tools\verify.ps1
.\tools\build.ps1 -Target all
```

สคริปต์ใช้ Flutter SDK `C:/src/flutter` โดยตรง เปลี่ยนด้วย `-FlutterRoot` ได้ เครื่องนี้ติดตั้ง ATL ให้ VS2019 แล้ว เพิ่ม NuGet config เฉพาะโครงการ ใช้ Gradle 8.12, Android compile SDK 36, NDK 27 และปิด Kotlin incremental เพื่อรองรับโครงการบน F: กับ Pub cache บน C:

ยังไม่ได้ทดสอบ PostgreSQL จริงในรอบนี้ ใช้ `SCP_TEST_PG_URL` กับ Go tests เมื่อต้องตรวจ PostgreSQL ส่วนการนำ APK ขึ้น Store ต้องกำหนด release signing key ขององค์กรใน `app/android/key.properties` ก่อน
