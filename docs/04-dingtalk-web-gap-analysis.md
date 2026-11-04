# สิ่งที่ SCP Talk ยังขาด เมื่อเทียบเว็บไซต์ DingTalk

ตรวจวันที่ 4 พฤศจิกายน 2569 จากเว็บไซต์สากลที่ผู้ใช้ส่ง และเทียบ API/UI/บันทึกทดสอบใน workspace ปัจจุบัน

นี่คือการตรวจขอบเขตฟังก์ชัน ไม่ใช่การรับรองความเท่าเทียมของผลิตภัณฑ์ ไม่ได้ล็อกอินทดลอง DingTalk ทุกหน้า และรายการบนเว็บอาจต่างกันตามแพ็กเกจ ภูมิภาค หรือรุ่นแอป ไม่ใช้สถานะ “เตรียม connector แล้ว” แทน “ใช้งานฟีเจอร์จริงแล้ว”

## 1. Meeting: ช่องว่างหลัก

SCP Talk มีนัดหมาย เชิญสมาชิก ตอบรับ ยกเลิก เตือนก่อนเวลา และปฏิทินแล้ว ส่วน video endpoint สร้าง URL ชื่อห้องสุ่มจาก SCP_VIDEO_URL เท่านั้น UI เปิด URL ด้วย externalApplication ไม่มี media engine หรือหน้าห้องประชุมของ SCP Talk

หลักฐานโค้ด: server/internal/api/drive_calendar.go:createVideo, app/lib/ui/meetings_page.dart และ docs/03-setup-and-services.md

ฟังก์ชันในตารางอ้างอิง [DingTalk Meeting](https://www.dingtalk.io/products/dingtalk-meeting/)

| รหัส | ความสามารถที่ใช้เทียบ | สถานะ SCP Talk / งานที่ขาด |
|---|---|---|
| M00 | ประชุมเสียง/วิดีโอ | มี connector ภายนอก ยังไม่มีห้องประชุมในแอปและยังไม่ได้ทดสอบหลายผู้เข้าร่วมจริง |
| M01 | Calendar Booking | นัดหมายได้ แต่ยังไม่จองทรัพยากรห้องหรือเช็กเวลาว่าง/ชนกัน |
| M02 | One-Click Invitations | เชิญ/ตอบรับในองค์กรได้ ยังไม่มีหมายเลขประชุม โทรเชิญ หรือ guest join flow |
| M03 | Connect Chat | ยังไม่มีปุ่มเริ่มโทรจากแชตส่วนตัว/กลุ่ม หรือสถานะสายเรียกเข้า |
| M04 | Screen / Document / Whiteboard Sharing | ยังไม่เชื่อมแชร์จอ เอกสารร่วมแก้ไข หรือไวต์บอร์ด |
| M05 | Multi-Person Annotation | ยังไม่มีเขียน/วาดร่วมบนภาพแชร์ |
| M06 | Group Discussion | ยังไม่มี breakout rooms |
| M07 | Waiting Room | ยังไม่มีห้องรอและอนุมัติผู้เข้าร่วมใน SCP Talk |
| M08 | Screen Watermark | ยังไม่มีลายน้ำระหว่างแชร์จอ; ลายน้ำไม่ได้รับประกันการป้องกันภาพหน้าจอ |
| M09 | Internal Meeting | ตรวจสิทธิ์ดูนัดใน API ได้ แต่ยังไม่บังคับตัวตน/สมาชิกที่ media server จริง |
| M10 | Chat and Emoji Interaction | แชตทั่วไปมีแล้ว แต่ยังไม่มีแชต/อีโมจิภายใน session ประชุม |
| M11 | Group Photo | ยังไม่มีถ่ายภาพหมู่พร้อมนับถอยหลัง |
| M12 | Virtual Background / Beauty / Filters | ยังไม่มีตัวควบคุมใน SCP Talk |

ความสามารถที่ Jitsi อาจมีเองจะยังไม่นับเป็นของ SCP Talk จนกว่าจะตั้งค่า เชื่อม และทดสอบเส้นทางใช้งานจริง รวมถึงสิทธิ์เข้าห้อง

## 2. ส่วนอื่นบนเว็บไซต์

| หมวด / แหล่งอ้างอิง | SCP Talk มีอะไรแล้ว | ส่วนที่ขาด |
|---|---|---|
| [Instant Messaging](https://www.dingtalk.io/products/dingtalk-im/) | แชตส่วนตัว/กลุ่ม ไฟล์ อ่านแล้ว ดึงกลับ ตอบกลับ ส่งต่อ ค้นหา ซิงก์ | แก้ไขข้อความที่ส่งแล้ว, ปักหมุดทั่วไป, จับภาพจอในแอป, กลุ่มภายนอก/โครงการเป็นประเภทแยก, AI สรุปแชต, ป้องกันจับภาพจอ |
| [Calendar](https://www.dingtalk.io/products/dingtalk-calendar) | เดือน/เลือกวัน กิจกรรมส่วนตัว นัดประชุม/ตอบรับ | free/busy, สิทธิ์แชร์ตาราง, team/public calendar subscriptions, การประสานหลายเขตเวลา, widget, จองห้องประชุม |
| [Drive](https://www.dingtalk.io/products/dingtalk-drive/) | อัปโหลด ค้นหา ดาวน์โหลด เปลี่ยนชื่อ ลบ ตรวจสมาชิก/ผู้ส่ง/admin | co-edit เอกสาร, view-only, dynamic watermark, การเข้ารหัสไฟล์แบบที่ผู้ให้บริการระบุ; ปัจจุบันไฟล์องค์กร SCP Talk ไม่ได้ใช้ E2EE จากห้อง text |
| [Documents](https://www.dingtalk.io/products/dingtalk-document) | ยังไม่มี editor ออนไลน์ | เอกสารร่วมเขียน, forms, whiteboard, mind map, knowledge base, wiki |
| [AI Minutes](https://www.dingtalk.io/products/ai-minutes) | ยังไม่มี | ถอดเสียง/ระบุผู้พูด/แปลภาษา, สรุปและแบ่งหัวข้อ, ดึงงานพร้อมผู้รับผิดชอบ/กำหนดส่ง, template ตามบริบท |
| [AI Table](https://www.dingtalk.io/products/ai-table/) และ [หน้าแรก](https://www.dingtalk.io/) | ยังไม่มี | ตารางข้อมูล/no-code business apps, automation และ dashboard |
| [Mail](https://www.dingtalk.io/products/dingtalk-mail/) | บัญชีใช้ email เป็นชื่อ login เท่านั้น | กล่องจดหมายจริง, custom domain, shared mailbox, email-to-chat และกฎจัดการ mail |
| [FAQ](https://www.dingtalk.io/qa) | องค์กร/แผนก/สิทธิ์พื้นฐาน อุปกรณ์ที่เข้าสู่ระบบ QR/MFA | task delegation, approval workflow, attendance tracking; SSO/วงจรบัญชีที่องค์กรควบคุม และ bulk provisioning ยังไม่มี (Enterprise Accounts บนเว็บระบุเป็น beta) |
| [แพลตฟอร์ม](https://www.dingtalk.io/download) | build Windows/Android และทดสอบ emulator | ยังไม่มี build/ทดสอบ iOS, iPadOS, macOS ในโครงการนี้ |

### งานขยายที่เราควรมี แต่ไม่ควรอ้างว่าหน้าเว็บนี้ยืนยันครบ

รายการต่อไปนี้เป็นข้อเสนอด้านผลิตภัณฑ์/การใช้งานจริงจากการประเมิน ไม่ใช่ข้อความยืนยันจากหน้า Meeting ที่ผู้ใช้ส่ง:

- โฮสต์ปิดไมค์/กล้อง นำคนออก ล็อกห้อง จัดสิทธิ์แชร์จอ เปลี่ยนอุปกรณ์เสียง และแสดงคุณภาพเครือข่าย
- ระบบบันทึกประชุม พร้อมการแจ้งผู้ร่วมประชุม สิทธิ์เปิดดู อายุเก็บ และพื้นที่จัดเก็บ
- ปฏิทินนัดซ้ำ/agenda/สัปดาห์ และแก้เฉพาะ occurrence
- Drive แบบโฟลเดอร์ ประวัติรุ่น กู้คืน โควตา และลิงก์แชร์ที่ตั้งอายุได้ (ต้องตรวจเอกสารผลิตภัณฑ์ละเอียดก่อนระบุความเท่าเทียม)
- ถ้าจะเป็นระบบองค์กรจริง ต้องมีการทดสอบโหลด/กู้คืน backup/สิทธิ์ข้ามองค์กรและหลายอุปกรณ์เพิ่มเติม

## 3. ของที่มีโค้ดแล้ว แต่ยังไม่เปิดใช้งานจริง

- SMS: มี enrollment/login, OTP expiry/rate limit/replay protection และ adapter ตัวอย่าง ยังไม่มี provider credentials/การส่งจริง
- FCM: มี server HTTP v1, queue/retry/token lifecycle และ Android native service แต่ APK ปัจจุบันไม่ได้ฝัง Firebase app options จริง
- Jitsi: มีสร้าง/เปิดลิงก์ แต่ยังไม่มี media server ขององค์กร และไม่ใช่ประชุมที่ฝังในแอป
- ชีวมิติ/กล้อง: มีโค้ดและ build ผ่าน ยังต้องตรวจ hardware และ permissions จริง

## 4. ลำดับงานที่แนะนำ

นี่เป็นลำดับเสนอให้ตรวจรับ ไม่ใช่การเริ่มเขียนโค้ดในรอบตรวจรายการนี้

1. Meeting ขั้นใช้งานจริง: media/TURN/TLS, ห้องประชุมในแอป, ตัวตนผู้เข้าร่วม, waiting room และการควบคุมโฮสต์
2. เชื่อม Chat → โทร/นัด → ห้องประชุม → ข้อความสรุปกลับแชต; ทดสอบ Windows+Android อย่างน้อยสองบัญชี
3. แชร์หน้าจอ/เอกสาร และประสานปฏิทิน/ห้องประชุม; เปิด Push จริงเพื่อรับสาย/การแจ้งเตือนเมื่อปิดแอป
4. ปักหมุด/แก้ไขข้อความ และเพิ่มสิทธิ์ Drive/ปฏิทินตามความต้องการองค์กร
5. Docs/Knowledge, AI Minutes, งาน/อนุมัติ/ลงเวลา และ AI Table เป็นโมดูลใหม่ แยกกำหนดขอบเขตและเกณฑ์ตรวจรับ

เอกสาร feature matrix เดิมอิง APK metadata เป็นหลัก ไม่ครอบคลุมชุดผลิตภัณฑ์เว็บปัจจุบันทั้งหมด การมีชื่อโมดูลใน UI/API ไม่เท่ากับมีความสามารถละเอียดเท่าต้นแบบ
