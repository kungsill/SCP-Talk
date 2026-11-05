# SCP Talk

แอปสื่อสารองค์กรด้วย Flutter (Windows/Android), Dart client core และ Go server (SQLite/PostgreSQL)

## เริ่มใช้

1. เรียก `tools/start-server.ps1` เพื่อเริ่มเซิร์ฟเวอร์ทดสอบในเครื่อง
2. แตก `dist/SCP-Talk-Windows.zip` แล้วเปิด `scp_talk.exe` หรือใช้ `dist/SCP-Talk-Android-debug.apk` สำหรับทดสอบ Android
3. ใส่ URL ของเซิร์ฟเวอร์ในหน้าเข้าสู่ระบบ สมัครบัญชี และสร้างองค์กรแรก

ห้องประชุมเสียง/วิดีโอใช้ผ่านเว็บ (`web/`, LiveKit) โดยแอปเป็นตัวเชื่อมเปิดเว็บ ดู [โครงสร้างแบบเว็บก่อน](docs/07-web-first-architecture.md) และ [web/README.md](web/README.md)

อ่าน [คู่มือติดตั้งและตั้งค่าบริการ](docs/03-setup-and-services.md) และ [สถานะการพัฒนาล่าสุด](docs/02-work-log.md)

รายการพัฒนาถัดไป: [แผนงานตามลำดับและเกณฑ์ตรวจรับ](docs/05-development-roadmap.md)

## ความสามารถ

องค์กร/สมาชิก/แผนก, แชตส่วนตัวและกลุ่ม, ข้อความ/รูป/ไฟล์, ตอบกลับและส่งต่อ, ค้นหาตามสิทธิ์, DING พร้อมยืนยัน, ซิงก์และ outbox, QR login, TOTP MFA/รหัสสำรอง, ปลดล็อกด้วยระบบอุปกรณ์, ข้อความเข้ารหัสและตั้งเวลาลบ, ปฏิทินและกิจกรรมส่วนตัว, นัดประชุม/เชิญ/ตอบรับ, ไฟล์องค์กร และ audit log

เตรียมการเชื่อม SMS, FCM HTTP v1 และ Jitsi แล้ว แต่ต้องใส่ค่าบริการจริงก่อนใช้งาน รอบนี้ไม่มีการสร้างบัญชี เสียค่าบริการ ส่ง SMS/Push จริง หรือติดตั้ง media server

## ตรวจและ build

ฟอร์มภายในองค์กรบนเว็บอยู่ที่ `/forms` พร้อมตัวสร้างคำถาม สิทธิ์ผู้ตอบ ตารางผลลัพธ์ และ CSV ดู [การใช้งานและผลทดสอบ D4](docs/10-internal-forms.md)

เว็บมีเอกสารร่วมแก้ไข (`/docs`) และคลังความรู้ (`/wiki`) พร้อมความเห็น ประวัติรุ่น กู้คืน สิทธิ์ และค้นหาแล้ว ดู [ผลตรวจและขอบเขต D2/D3](docs/09-documents-and-wiki.md)

```powershell
.\tools\verify.ps1
.\tools\build.ps1 -Target all
```

ค่าเริ่มต้น Flutter SDK: `C:/src/flutter`; เปลี่ยนด้วย `-FlutterRoot` ส่วน Go ต้องมีใน PATH ผล build อยู่ใน `dist/<timestamp>/`
