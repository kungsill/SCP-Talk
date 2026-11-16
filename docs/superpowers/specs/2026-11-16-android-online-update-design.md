# อัปเดตแอป Android ผ่านเซิร์ฟเวอร์ — Design (short)

วันที่ 16 พฤศจิกายน 2569

**Intent:** ผู้ใช้ถามว่า "อัพเดต ออโต้ไหม" แล้วสั่ง "build ขึ้นมือถือก่อน อัพเดท ออนไลน์ ด้วย" — เมื่อมีรุ่นใหม่ ไม่ต้องเสียบสาย USB อีก
แอปบอก "มีรุ่นใหม่" แล้วกดอัปเดตจากเซิร์ฟเวอร์ขององค์กรเองได้ (ไม่มี Play Store)

**Goals:** แอปตรวจรุ่นจากเซิร์ฟเวอร์ตอนเปิด และจากหน้า ฉัน → "ตรวจสอบอัปเดต"; ดาวน์โหลด APK, ตรวจ SHA-256, เปิดตัวติดตั้งของ Android
**Non-goals:** ติดตั้งเงียบโดยไม่ถาม (Android ไม่อนุญาต), บังคับอัปเดต, Windows
**Anti-goals:** ติดตั้งไฟล์ที่ไม่ตรง SHA-256; เซิร์ฟเวอร์ส่งไฟล์นอกโฟลเดอร์ที่กำหนด

**Approaches:** (1) เซิร์ฟเวอร์ SCP ให้ไฟล์และ manifest — เลือก เพราะใช้เครื่องเดิมและหน้าเว็บอัปเดตเองอยู่แล้ว;
(2) Play Store in-app update — ไม่มีบัญชี Play และเป็นแอปภายใน; (3) Firebase App Distribution — บริการภายนอก ขัดแนว self-hosted

**Design**
- เซิร์ฟเวอร์: `SCP_APP_DIR` (ค่าเริ่มต้น `./data/app`) มี `android.json` = `{versionCode, versionName, file, sha256, notes}` และไฟล์ APK
  - `GET /api/v1/app/android` (public) → `{versionCode, versionName, sha256, size, notes, url}` หรือ 404 `no_release`
  - `GET /api/v1/app/android/apk` → ไฟล์ APK; ชื่อ `file` ต้องเป็นชื่อไฟล์ล้วน (ไม่มี `/`, `\`, `..`)
- แอป: เทียบ `versionCode` กับ build number ของตัวเอง ใหม่กว่า → กล่อง "มีรุ่นใหม่ x (n)" [ภายหลัง] [อัปเดต] → แถบดาวน์โหลด → ตรวจ SHA-256 → เปิดตัวติดตั้ง
  - ถามครั้งเดียวต่อการเปิดแอป; หน้า ฉัน ตรวจเองได้ทุกเมื่อ; เพิ่ม `REQUEST_INSTALL_PACKAGES`
- เผยแพร่: `tools/publish-android.ps1` build ด้วย build number = `git rev-list --count HEAD` (เพิ่มขึ้นเอง), ตรวจว่า Dart ไม่ค้างรุ่นเก่า, คัดลอก APK + เขียน `android.json` ลง app dir และ `dist/`

**Claude's calls:** endpoint เป็น public (APK ไม่มีความลับ ให้ตรวจได้ก่อนล็อกอิน); build number จากจำนวน commit; ไม่บังคับอัปเดต
**Note:** อัปเดตทับได้เฉพาะ APK ที่เซ็นด้วยกุญแจเดียวกัน (ตอนนี้คือ debug key ของเครื่องนี้)
