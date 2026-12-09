# แอป iPhone (TestFlight) และการสร้างแอปบน GitHub

แอป SCP Talk ทำทั้ง Android และ iPhone จากโค้ดชุดเดียว (`app/`) iPhone แจกผ่าน TestFlight ส่วน Android อัปเดตในแอปเหมือนเดิม

## สิ่งที่พร้อมแล้ว

- **โปรเจกต์ iPhone อยู่ที่ `app/ios`**
  - รหัสแอป (bundle ID) คือ `th.scp.talk` เหมือน Android ชื่อบนหน้าจอคือ "SCP Talk"
  - ตั้งข้อความขอสิทธิ์ไว้ครบ: กล้อง ไมค์ รูปภาพ ตำแหน่ง และ Face ID
- **แจ้งเตือนบน iPhone ส่งผ่าน Apple โดยตรง ไม่ใช้ Firebase**
  - แอปส่งรหัสเครื่อง (`apns:...`) ให้เซิร์ฟเวอร์
  - เซิร์ฟเวอร์ส่งข้อความกลาง ๆ เท่านั้น เหมือน Android
  - ห้ามรบกวนและการปิดเสียงแชตใช้ได้เหมือนกัน
- **หน้าที่ฝังในแอปเปิดใน iPhone ได้แล้ว:** หน้าโทร ลงเวลา และสแกน QR เข้าสู่ระบบ
- **GitHub Actions** (`.github/workflows/mobile.yml` ชื่อ "Mobile apps") สร้างแอปบนเครื่องของ GitHub ไม่ต้องมี Mac หรือ Android SDK
- **สายเรียกเข้าเต็มจอแบบโทรศัพท์ (CallKit)** ดังได้แม้แอปปิดอยู่หรือล็อกจออยู่
  - หน้าจอขึ้นว่า "SCP Talk · สายเรียกเข้า" ไม่ขึ้นชื่อผู้โทร เพราะชื่อไม่ส่งผ่าน Apple
  - **ปฏิเสธ:** ผู้โทรรู้ทันที ใช้ได้แม้แอปยังไม่เปิด
  - **รับสาย:** แอปเปิดหน้าโทรและเข้าสายให้เอง ถ้ารับจากหน้าจอล็อก ต้องปลดล็อกแล้วแตะไอคอน SCP Talk บนหน้าจอโทร (สายยังต้องไม่หมดเวลาดัง)
  - ระหว่างคุย แถบสีเขียวด้านบนพากลับเข้าแอปได้ วางสายจากหน้าจอโทรของ iPhone ก็ได้
  - เครื่องที่ยังไม่ได้อัปเดตแอป ยังได้แจ้งเตือน "มีสายเรียกเข้า" เหมือนเดิม

## ระหว่างรอบัญชี Apple

เจ้าหน้าที่ที่ใช้ iPhone ติดตั้งเว็บแอปลงหน้าจอโฮมได้เลย:

1. เปิด SCP Talk ใน Safari
2. กดปุ่ม "ติดตั้งแอป" บนหน้าเว็บ (มีวิธีทำเป็นภาษาไทยให้)

iOS 16.4 ขึ้นไปรับแจ้งเตือนได้

## ตรวจว่าแอป iPhone สร้างได้ (ทำได้เลย ไม่ต้องมีบัญชี Apple)

1. **รันเอง:** ทุกครั้งที่ push ไฟล์ใน `app/ios/`, `app/pubspec.yaml` หรือ `app/pubspec.lock` (ทุก branch) workflow **Mobile apps** จะรันขั้นคอมไพล์เอง
2. **ดูผล:** GitHub › Actions › Mobile apps ถ้าขั้น "Compile (unsigned)" ผ่าน แปลว่าโค้ด iPhone คอมไพล์ได้
3. **ปุ่ม Run workflow:** ปุ่มนี้ (และการติ๊ก testflight / android) จะขึ้นก็ต่อเมื่อไฟล์ `.github/workflows/mobile.yml` อยู่ใน branch หลักของ repo แล้ว (ตอนนี้คือ `feature/dingtalk-mobile-app`) ต้อง merge ก่อนส่งขึ้น TestFlight ครั้งแรก

เครื่อง Mac ของ GitHub คิดนาทีแพงกว่าปกติ (สำหรับ repo ส่วนตัวนับ 10 เท่า) ครั้งหนึ่งใช้ราว 10–15 นาที จึงไม่รันทุกครั้งที่ push ต้องเป็นไฟล์ฝั่ง iPhone หรือปลั๊กอินเท่านั้น

## เมื่อได้บัญชี Apple Developer แล้ว

1. **สมัคร Apple Developer Program** (99 ดอลลาร์ต่อปี)
   - สมัครในนามโรงพยาบาลต้องมีเลข D-U-N-S (ขอฟรี ใช้เวลาหลายวัน)
   - ลองขอยกเว้นค่าธรรมเนียมได้ถ้าเป็นหน่วยงานรัฐ
2. **App Store Connect › แอป › +** สร้างแอปใหม่
   - Platform: iOS · ชื่อ: SCP Talk · Bundle ID: `th.scp.talk` · SKU: `scp-talk`
3. **App Store Connect › Users and Access › Integrations › App Store Connect API**
   - สร้างกุญแจสิทธิ์ App Manager แล้วดาวน์โหลดไฟล์ `.p8` (ดาวน์โหลดได้ครั้งเดียว)
   - จด Key ID และ Issuer ID
4. **GitHub › Settings › Secrets and variables › Actions** เพิ่ม secrets:
   - `ASC_KEY_ID`, `ASC_ISSUER_ID`
   - `ASC_KEY_P8`: เนื้อไฟล์ `.p8` ทั้งไฟล์
   - `APPLE_TEAM_ID`: ดูที่ developer.apple.com › Membership
5. **รัน workflow "Mobile apps"** ติ๊ก **testflight**
   - รอบแรกระบบจะสร้าง App ID และใบรับรองให้อัตโนมัติ
   - รออีก 10–30 นาที รุ่นนั้นจะขึ้นใน App Store Connect › TestFlight
6. **กุญแจแจ้งเตือน (APNs)**
   - developer.apple.com › Keys › + › ติ๊ก Apple Push Notifications service › ดาวน์โหลด `.p8`
   - วางไฟล์ไว้ที่ `C:\SCPTalk-Server\config\` แล้วเพิ่มใน `C:\SCPTalk-Server\config\scptalk.env`:
     ```
     SCP_APNS_KEY_FILE=C:\SCPTalk-Server\config\AuthKey_XXXXXXXXXX.p8
     SCP_APNS_KEY_ID=XXXXXXXXXX
     SCP_APNS_TEAM_ID=YYYYYYYYYY
     ```
   - restart เซิร์ฟเวอร์ (กุญแจนี้เป็นคนละอันกับกุญแจในข้อ 3)
   - กุญแจเดียวกันนี้ใช้ส่งทั้งแจ้งเตือนและสายเรียกเข้า (VoIP) ไม่ต้องขอใบรับรอง VoIP แยก
7. **แจกให้เจ้าหน้าที่ (เชิญทางอีเมลเท่านั้น ห้ามเปิด Public Link):** แอปนี้ใช้ภายในโรงพยาบาลเดียว ลิงก์สาธารณะทำให้ใครก็ติดตั้งได้
   - TestFlight › External Testing › สร้างกลุ่ม "เจ้าหน้าที่" › Add Testers ใส่อีเมล Apple ID ของเจ้าหน้าที่ (เพิ่มทีละหลายคนด้วยไฟล์ CSV ได้ สูงสุด 10,000 คน)
   - **ไม่ต้องเปิด Public Link** ถ้าเผลอเปิด ให้กด Disable
   - รุ่นแรกต้องส่งให้ Apple ตรวจ (Beta App Review) ราว 1–2 วัน
   - ต้องใส่คำอธิบายแอป อีเมลติดต่อ และ**บัญชีทดลองให้ผู้ตรวจของ Apple เข้าระบบได้** ควรสร้างบัญชีทดสอบแยกไว้ ไม่ใช้บัญชีจริงของเจ้าหน้าที่
   - ทีมดูแลระบบไม่เกิน 100 คนใส่ใน Internal Testing ได้ ไม่ต้องรอ Apple ตรวจ แต่ต้องเพิ่มเป็นผู้ใช้ใน App Store Connect ก่อน
8. **เจ้าหน้าที่ติดตั้ง:** เปิดอีเมลเชิญบน iPhone แล้วกด View in TestFlight (ต้องลงแอป TestFlight จาก App Store ก่อน ฟรี)
   - รุ่นใหม่จะแจ้งเตือนในแอป TestFlight ให้อัปเดต
   - แต่ละรุ่นใช้ได้ 90 วัน ต้องส่งรุ่นใหม่ก่อนหมดอายุ
   - คนที่ลาออก: ลบอีเมลออกจากกลุ่มใน TestFlight และปิดบัญชีใน SCP Talk ด้วย
   - ถ้าจะใช้ยาวโดยไม่ต้องส่งรุ่นใหม่ทุก 90 วัน: ยังเก็บไว้เฉพาะองค์กรได้ด้วย Apple Business Manager (Custom App) หรือแอปแบบ Unlisted ซึ่งไม่ขึ้นในการค้นหา App Store ค่อยตัดสินใจทีหลังได้

**ต้องยืนยันเอง:** ใน `Info.plist` ตั้ง `ITSAppUsesNonExemptEncryption = false` ไว้ หมายถึงแอปใช้การเข้ารหัสมาตรฐานเท่านั้น (HTTPS และแชตเข้ารหัสด้วยอัลกอริทึมมาตรฐาน) TestFlight จึงไม่ถามเรื่องการส่งออกการเข้ารหัสทุกครั้ง ถ้าฝ่ายกฎหมายเห็นต่าง ให้ลบบรรทัดนี้แล้วตอบคำถามใน App Store Connect แทน

## ข้อความสำหรับส่งตรวจ TestFlight (Beta App Review)

ผู้ตรวจของ Apple อ่านภาษาอังกฤษ คัดลอกไปวางใน App Store Connect › TestFlight › Test Information ได้เลย

**ก่อนส่งตรวจ: สร้างบัญชีทดลอง**
1. สร้างบัญชีชื่อ "Apple Review" เช่น สมัครด้วยรหัสเชิญขององค์กร ใช้อีเมลอย่าง `apple-review@kpsnana.com` และรหัสผ่านที่ไม่ใช้ที่อื่น แล้วลองเข้าระบบเองหนึ่งครั้ง ให้แน่ใจว่าไม่ติดหน้าบังคับเปลี่ยนรหัส
2. ใส่ไว้ในองค์กรทดสอบ หรือแผนกที่ไม่มีข้อมูลจริง และ**อย่าให้สิทธิ์ผู้ดูแล**
3. ส่งข้อความหาบัญชีนี้สัก 1–2 ข้อความ ผู้ตรวจจะได้เห็นว่าแชตทำงาน
4. หลัง Apple อนุมัติแล้ว ปิดบัญชีนี้ได้ (ตอนส่งรุ่นใหม่อาจต้องเปิดอีกครั้ง)

**Beta App Description**
```
SCP Talk is the internal communication app of a Thai public hospital. Staff use it for
chat, voice and video calls, meetings, attendance check-in, announcements and an internal
AI assistant. Accounts are created by the hospital; there is no public sign-up.
```

**What to Test**
```
Sign in with the demo account below. Open a chat and send a message; place a voice call;
set your status to "Do not disturb" (Me tab, or the status button) and see that
notifications stop. The app is in Thai.
```

**Sign-in information** (ช่อง "Sign-in required" ติ๊กไว้): อีเมลและรหัสผ่านของบัญชีทดลองข้างบน

**Review notes**
```
Incoming calls use CallKit with a VoIP push and show "SCP Talk" as the caller (no names are
sent through Apple's servers). Location is used only when staff check in for work, to confirm
they are at the hospital. Face ID is optional, to lock the app on the device.
```

## Android บน GitHub (ไม่บังคับ)

เดิมสร้าง APK จากเครื่องพัฒนา (`tools/publish-android.ps1`) ถ้าจะให้ GitHub สร้างแทน:

1. **ใช้กุญแจเซ็นตัวเดิมของ APK ที่ติดตั้งอยู่แล้วเท่านั้น** ถ้าใช้กุญแจอื่น มือถือที่ติดตั้งไว้จะอัปเดตไม่ได้
2. เพิ่ม secrets:
   - `ANDROID_KEYSTORE_BASE64`: ไฟล์ keystore แปลงเป็น base64
   - `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`
   - `FIREBASE_LOCAL_JSON`: เนื้อไฟล์ `app/firebase.local.json`
3. รัน workflow ติ๊ก **android** แล้วดาวน์โหลด APK จากหน้าผลการรัน
4. เผยแพร่ด้วยคำสั่งด้านล่าง (ใส่ APK ไว้ที่ `app/build/app/outputs/flutter-apk/app-release.apk` ก่อน):
   ```
   .\tools\publish-android.ps1 -SkipBuild -AppDir C:\SCPTalk-Server\app
   ```
