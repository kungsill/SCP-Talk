# เริ่มติดตั้งตัวอย่าง SCP Notify ทีละแนวทาง

วันที่จัดทำ: 19 พฤศจิกายน 2569 · สำหรับแอดมินและผู้พัฒนาเว็บต้นทาง

ชุดนี้เป็นตัวอย่างติดตั้งและจุดต่อเข้าระบบ ไม่ได้เปลี่ยนเว็บ Refer, IPD หรือโปรเจกต์ Google ของคุณให้เอง ตัวอย่างที่ต้องเชื่อมกับบัญชี/ฐานข้อมูลเดิมมีขั้นตอนระบุไว้ด้านล่าง เอกสารฉบับ PDF/HTML มีภาคผนวกโค้ดพร้อมเลขบรรทัดและคำอธิบายจุดสำคัญ

## 1. เลือกเริ่มจากตัวไหน

| งาน | ไฟล์หลัก | สิ่งที่ต้องทำก่อน |
|---|---|---|
| Google Forms ให้แอดมินช่วยเชื่อม | tools/notify/GoogleFormsExample.gs | เปิดเก็บอีเมล Verified และสร้างช่องทางฟอร์ม |
| พนักงานกดเชื่อมเองผ่าน Google | workshop/gas/SelfService.gs + Connect.html | Deploy แบบผู้เข้าใช้, อนุญาตอีเมล, ตั้งแอดมิน |
| เว็บ Apps Script จองเวร/วัน off | SelfService.gs + Connect.html + BusinessEvents.gs | เพิ่มจุดคิวหลังบันทึกรายการที่ตรวจสิทธิ์แล้ว |
| ทดลอง Node.js โดยแอดมิน | workshop/node/admin-demo.mjs | Node 22+, token, ไฟล์ข้อมูลส่วนตัว |
| เว็บ PHP / Refer | workshop/php/ ทั้งโฟลเดอร์ | PHP 8+, PDO MySQL, cURL, session/CSRF เดิม |
| IPD / Next.js | workshop/ipd/ ทั้งโฟลเดอร์ | เพิ่ม Prisma model, migrate/generate, ต่อ route/UI/worker |
| LINE / MOPH / Telegram | workshop/external/channels.mjs | ข้อมูลรับรองบริการและผู้รับที่ผูก/ยินยอมแล้ว |
| ห้องบอต 1:1 ใน SCP Talk | จัดการ → บอตแชต | สร้างช่องทางแล้วเปิดใช้บอตของช่องทางนั้น |

แตก ZIP โดยรักษาโครงสร้าง tools/notify และ docs ไว้ อย่าย้าย admin-demo.mjs ออกเดี่ยว ๆ เพราะ import ตัวเชื่อมและแม่แบบข้อความจากโฟลเดอร์ข้างเคียง ตัวอย่างตำแหน่งทดลองในคู่มือนี้คือ C:\SCPNotify-Lab ซึ่งคุณเลือกเปลี่ยนได้

## 2. เตรียมช่องทางและบอตครั้งแรก

1. เข้า SCP Talk ด้วยบัญชีผู้ดูแล เปิด จัดการ → SCP Notify
2. สร้างช่องทางตามเว็บไซต์: ฟอร์มใช้ URL บน docs.google.com; Refer ใช้ origin ของ Refer; IPD ใช้ origin ของ IPD จริง แยก token ต่อระบบ
3. เก็บ SCP_NOTIFY_URL=https://talk.kpsnana.com และ SCP_NOTIFY_TOKEN=scpn_... ฝั่งเซิร์ฟเวอร์ อย่าใส่ token ในหน้าเว็บที่พนักงานดาวน์โหลดได้
4. ถ้าต้องการห้องบอต เปิด จัดการ → บอตแชต เลือกช่องทาง ตั้งชื่อ รูป ข้อความต้อนรับ และเมนู เปิดให้ใช้ แล้วบันทึก
5. พนักงานยังต้องเชื่อมบัญชีครั้งแรก เมื่อข้อความแรกเข้า ระบบจึงเปิดห้องบอตส่วนตัวให้อัตโนมัติ บอตเดียวแยกห้องของพนักงานแต่ละคน ไม่ใช่ห้องกลุ่ม

กุญแจของเว็บไซต์ใช้ส่งให้ผู้รับที่ยืนยันเว็บไซต์นั้นแล้ว ชื่อพนักงานเป็นข้อความแสดงผล รหัสบัญชีที่ตรวจแล้วเป็นตัวเลือกผู้รับ ไม่ใช้ชื่อจับคู่สองระบบ

## 3. ข้อความหลายบรรทัดและชื่อผู้รับ

ข้อความที่ต้องการให้เห็น:

```text
สวัสดีครับ คุณสมใจ
จองเวรสำเร็จ
วันและเวลา: 25 พฤศจิกายน 2569 เวลา 08:00–16:00

หน่วยงาน: หอผู้ป่วยใน
เวร: เช้า
สถานะ: บันทึกแล้ว
ขอบคุณครับ
```

JavaScript / Node / Apps Script ใช้ array ของข้อความ แล้ว join ด้วย newline:

```js
const name = 'สมใจ';
const body = [
  'สวัสดีครับ คุณ' + name,
  'จองเวรสำเร็จ',
  'วันและเวลา: 25 พฤศจิกายน 2569 เวลา 08:00–16:00',
  '',
  'หน่วยงาน: หอผู้ป่วยใน',
  'เวร: เช้า',
  'สถานะ: บันทึกแล้ว',
  'ขอบคุณครับ',
].join('\n');
```

const name คือค่าชื่อจากข้อมูลพนักงาน; ข้อความแต่ละสมาชิกคือหนึ่งบรรทัด; สมาชิกว่าง '' เว้นบรรทัด; join('\n') รวมให้เป็นข้อความเดียว อย่าใช้ join('\\n') เพราะจะเห็นเครื่องหมาย backslash+n แทนขึ้นบรรทัดจริง

PHP ใช้ implode("\n", [...]) ต้องใช้ double quote รอบ \n เพื่อให้เป็น newline ส่วน JSON ให้ JSON.stringify/json_encode สร้างเอง ไม่ประกอบ JSON ด้วย string เพราะชื่อที่มีเครื่องหมายคำพูดจะทำให้ข้อมูลเสีย

SCP Notify รับ title สูงสุด 120 ตัวอักษรและ body สูงสุด 4000 ตัวอักษร ใช้ title สั้นสำหรับหัวข้อ และ body สำหรับหลายบรรทัด ไม่ส่ง HTML เช่น br เพื่อขึ้นบรรทัด บอตแสดงเป็นข้อความ ไม่ประมวลผลแท็ก HTML

ตัวอย่างแม่แบบกลางอยู่ workshop/common/message.mjs เปลี่ยน subject/detail/footer ได้โดยไม่เปลี่ยน recipientId รายละเอียดเองก็มีหลายบรรทัดได้ ไม่ส่งเลขบัตร รหัสผ่าน หรือข้อมูลที่ไม่จำเป็นในข้อความ

## 4. Google Forms — แอดมินช่วยเชื่อม

1. เปิด Forms → การตั้งค่า → การตอบกลับ → รวบรวมอีเมล → ยืนยันแล้ว (Verified)
2. เปิด Apps Script ของฟอร์ม คัดลอก GoogleFormsExample.gs ฉบับใหม่ทั้งไฟล์ไปวางใน Code.gs บันทึก อย่าวางทับในฟังก์ชัน myFunction เดิม ให้แทนเนื้อหาทั้งไฟล์
3. แก้ SCP_FORM_ID เป็น ID จาก URL ของฟอร์มคุณ หากใช้ Notification Test Form เดิมไม่ต้องเปลี่ยน ค่าหลัง /d/ และก่อน /edit คือ ID
4. แก้ชื่อคำถามใน SCP_TEST_QUESTION, SCP_CHANNEL_QUESTION และ SCP_NAME_QUESTION ให้ตรงคำถามในฟอร์ม หากไม่มีคำถามชื่อ จะทักว่า คุณผู้ใช้งาน หากมีคำถามช่องทาง ต้องเลือก Scp notify
5. Project Settings → Script Properties ตั้ง SCP_NOTIFY_URL, SCP_NOTIFY_TOKEN, SCP_LINK_EMAIL ของคนแรก แล้วบันทึก
6. รัน createConnection → คัดลอก connectUrl จาก log → ให้เจ้าของอีเมลเปิดด้วย SCP Talk ของตน → กดยืนยันภายใน 10 นาที
7. กลับ Apps Script รัน confirmConnection ตามด้วย testLinkedAccount ตรวจข้อความเข้า
8. รัน installTriggers ครั้งเดียว จากนั้นทดสอบโดยส่งฟอร์มจริง ไม่กด Run onFormSubmit
9. เพิ่มคนถัดไป: เปลี่ยน SCP_LINK_EMAIL แล้วทำข้อ 6–7 ซ้ำ ไม่ต้องเปลี่ยน token หรือติดตั้ง trigger ใหม่

จุดแก้ข้อความอยู่ใน onFormSubmit ตรง body: [...].join('\n') ส่วน email จาก getRespondentEmail ใช้เลือกผู้รับ ต้องคงเป็นอีเมล Verified อย่าเปลี่ยนเป็นคำตอบช่องชื่อ ไฟล์ฉบับนี้เพิ่มการป้องกันฟังก์ชันแอดมินกรณีเปิด portal ร่วมด้วย

คิวผู้ที่ยังไม่เชื่อมจะรอ ไม่ส่งไปแอดมินแทน เมื่อเชื่อมแล้ว trigger ลองส่งใหม่ทุก 5 นาที คิวบน Script Properties เหมาะกับปริมาณไม่มาก เมื่อลองส่งด้วย eventId เดิมต้องคงข้อความเดิม

## 5. Apps Script — พนักงานเชื่อมด้วยตนเอง

ตัวอย่างนี้มีหน้าเชื่อมจริงให้คัดลอก แต่ต้องนำไปติดตั้งใน Google และทดสอบสิทธิ์บัญชีจริงก่อนใช้ ไม่ใช่ปุ่มที่ติดตั้งในฟอร์ม/Refer ให้อัตโนมัติ

1. ถ้าใช้กับ Forms เดิม ให้ใช้โปรเจกต์เดียวกันและแทน GoogleFormsExample.gs ด้วยฉบับใหม่ก่อน เพื่อให้ฟังก์ชันตั้งค่าแอดมินมีการตรวจสิทธิ์ ห้ามเพิ่ม portal ทับโค้ด Forms รุ่นเก่า
2. เพิ่มไฟล์ Script ชื่อ SelfService แล้วคัดลอก workshop/gas/SelfService.gs ไปวาง
3. เพิ่มไฟล์ HTML ชื่อ Connect แล้วคัดลอก workshop/gas/Connect.html ไปวาง ชื่อไฟล์ต้องตรง HtmlService.createHtmlOutputFromFile('Connect')
4. ใช้ SCP_NOTIFY_URL และ SCP_NOTIFY_TOKEN ของช่องทางเดิม เพิ่ม SCP_PORTAL_ENABLED=true, SCP_ADMIN_EMAILS=อีเมลแอดมิน และ SCP_ALLOWED_EMAILS=อีเมลที่อนุญาตหลายคนคั่นด้วย comma เช่น a@example.com,b@example.com ถ้าแอดมินจะใช้ portal ให้ใส่แอดมินใน allowed ด้วย
5. Deploy → New deployment → Web app → Execute as: User accessing the web app เลือกผู้เข้าใช้ให้เหมาะกับองค์กร ห้ามเปลี่ยนเป็น Execute as me เพื่อแก้ปัญหาอีเมลว่าง เพราะจะเปลี่ยนบริบทสิทธิ์ของโค้ด
6. แจก URL /exec ให้พนักงานเปิดด้วยบัญชี Google ที่อนุญาต และอนุญาต scopes ที่ Google แสดงตามนโยบายองค์กร ไม่ให้สิทธิ์แก้ไขโปรเจกต์แก่พนักงานเพียงเพื่อใช้หน้าเว็บ
7. พนักงานกดสร้างลิงก์ → เปิด SCP Talk → ยืนยัน → กลับมากดตรวจการเชื่อมต่อ ระบบบันทึก mapping ของตนเอง ไม่ต้องให้แอดมินรัน confirmConnection
8. ให้ใช้อีเมลเดียวกันกรอก Forms ต่อได้ ตัวส่ง Forms อ่านคีย์ recipient รูปแบบเดียวกันใน Script Properties เจ้าของโปรเจกต์ยังต้องติดตั้ง trigger ตามบท 4

ถ้า Google ไม่คืนอีเมลหรือบัญชีไม่อยู่ใน allowed ตัวอย่างจะหยุด ไม่เปิดช่องกรอกอีเมลเอง ไม่ใช้ getEffectiveUser แทนผู้เข้าหน้าเว็บ หากแก้โค้ดภายหลัง ให้ Deploy เวอร์ชันใหม่ผ่าน Manage deployments

ฟังก์ชัน public ในไฟล์ SelfService มีแค่หน้า/ข้อมูลบัญชี/สร้างลิงก์/ยืนยัน helper ลงท้าย _ เรียกจาก browser ไม่ได้ ส่วน createConnection/confirmConnection/testLinkedAccount/installTriggers ของ Forms ตรวจ SCP_ADMIN_EMAILS เมื่อเปิด portal จึงไม่ให้พนักงานสั่งผูกอีเมลที่แอดมินกำลังตั้งไว้

## 6. เว็บ Apps Script — ส่งเมื่อจองเวรหรือขอวัน off

1. ใช้ SelfService.gs และ Connect.html จากบท 5 ในโปรเจกต์เว็บต้นทาง หากมี doGet อยู่แล้ว ให้เพิ่มหน้า Connect ผ่านตัวเลือกหน้าใน doGet เดิม ไม่สร้าง doGet ซ้ำสองอัน
2. เพิ่มไฟล์ Script ชื่อ BusinessEvents วาง BusinessEvents.gs
3. แอดมินตั้ง SCP_ADMIN_EMAILS แล้วรัน installBusinessTrigger ครั้งเดียว
4. หาจุด server ที่บันทึกการจองสำเร็จแล้ว และทราบเจ้าของรายการจากระบบเข้าสู่ระบบเดิม เพิ่ม queueBusinessEvent_ ดังนี้ ไม่รับ ownerEmail จากผู้ใช้ที่กรอกตามใจ

```js
// ส่วนนี้อยู่หลังบันทึกการจองและตรวจเจ้าของรายการแล้ว
queueBusinessEvent_({
  id: savedBooking.id,
  ownerEmail: savedBooking.verifiedOwnerEmail,
  ownerName: savedBooking.ownerName,
  dateLabel: '25 พฤศจิกายน 2569 เวลา 08:00–16:00',
  detail: ['หน่วยงาน: หอผู้ป่วยใน', 'เวร: เช้า'].join('\n'),
  url: 'https://your-registered-site.example/my-bookings',
});
```

savedBooking คือรายการที่เว็บคุณบันทึกจริง ต้องเปลี่ยนชื่อตัวแปรให้ตรงฐานข้อมูลเดิม URL ต้องอยู่ origin เดียวกับช่องทางที่ลงทะเบียน หากไม่มีหน้ารายละเอียดให้ตั้ง url: '' ไม่ใส่โดเมนตัวอย่างลงระบบจริง

businessRetryPending ส่งคิวทุก 5 นาที อ่านผู้รับของอีเมลเจ้าของรายการโดยไม่พึ่งชื่อ และตรึง payload ก่อนส่ง หากงานขึ้น needs-link/needs-review ให้แอดมินตรวจสาเหตุ ไม่เปลี่ยน recipient ของงานที่พยายามส่งแล้วโดยไม่ตรวจสอบ กรณีต่อ Sheets การบันทึกแถวและ Script Properties ไม่ใช่ transaction ร่วม ควรเพิ่มตัวตรวจรายการที่ยังไม่เข้าคิว หรือย้ายเป็น outbox บนฐานข้อมูลเมื่อใช้งานมาก

## 7. Node.js — ทดลองเชื่อมสองคนด้วย CLI

1. ติดตั้ง Node.js 22+ แตกชุดตัวอย่างเป็น C:\SCPNotify-Lab โดยรักษาโครงสร้างไฟล์
2. เปิด PowerShell ที่โฟลเดอร์นั้น ตั้งค่าต่อไปนี้ เฉพาะ token ให้แทนด้วยค่าจริง ห้ามนำไปโพสต์ในแชต/หน้าเว็บ

```powershell
$env:SCP_NOTIFY_URL = 'https://talk.kpsnana.com'
$env:SCP_NOTIFY_TOKEN = 'scpn_แทนด้วยกุญแจจริง'
$env:SCP_DATA_FILE = 'C:\SCPNotify-Lab\private\notify.json'
node tools/notify/workshop/node/admin-demo.mjs connect EMP001
```

3. ให้เจ้าของ EMP001 เปิดลิงก์ที่พิมพ์และยืนยันใน SCP Talk จากนั้นรัน:

```powershell
node tools/notify/workshop/node/admin-demo.mjs confirm EMP001
node tools/notify/workshop/node/admin-demo.mjs send EMP001 'สมใจ' B100
```

4. ทดสอบ EMP002 แยกบัญชีโดยเปลี่ยนรหัส/ชื่อ/รหัสจอง ตรวจว่าไม่มีข้อความข้ามคน
5. ลองคำสั่ง send เดิมอีกครั้ง เนื้อหาเดิมไม่เพิ่มงานใหม่ ถ้าต้องการการจองใหม่จริงให้ใช้รหัสรายการใหม่ ไม่ใช่สร้าง eventId ใหม่เพียงเพื่อ retry
6. เมื่อส่งไม่สำเร็จ รันคำสั่ง flush ภายหลัง โดยคง env และ SCP_DATA_FILE เดิม งาน waiting จะส่งตามเวลาลองครั้งถัดไป

```powershell
node tools/notify/workshop/node/admin-demo.mjs flush
```

admin-demo เป็นเครื่องมือแอดมิน ไม่เปิดเป็น HTTP API พนักงานไม่ต้องรัน CLI ไฟล์ JSON มี mapping/ข้อความ เก็บนอก webroot และไม่ commit ขึ้น Git ใช้ writer process เดียว สำหรับหลาย process ให้ใช้ฐานข้อมูล/outbox ตามตัวอย่าง IPD

ถ้าจะทำปุ่มเชื่อมในเว็บ Node เดิม ให้ import NotifyService ใน backend และเรียก connect/confirm ด้วย session.userId ที่ตรวจแล้ว เมื่อจองสำเร็จให้ enqueue ด้วยเจ้าของรายการจากฐานข้อมูล ไม่รับ recipientId หรือ userId อิสระจาก browser

## 8. PHP / Refer — วางไฟล์และจุดต่อ

ตัวอย่างนี้ต้องต่อกับ PDO/session/CSRF ของเว็บจริง ไม่ใช่นำไฟล์ routes.example.php ไปเปิดแล้วใช้งานได้ทันที เครื่องพัฒนาไม่มี PHP runtime จึงยังไม่ได้รันกับ MySQL จริง ต้องตรวจ php -l และทดสอบบน staging ก่อนขึ้นระบบจริง

1. สร้าง includes/scp-notify หรือโฟลเดอร์ private นอก public webroot คัดลอก SCPNotify.php ตัวเดิม, workshop/php/integration.php และ routes.example.php ไปด้วยกัน ปิด direct access หากเก็บใน webroot
2. สำรองฐานข้อมูล แล้วให้แอดมินรัน workshop/php/schema.sql ใน MySQL/MariaDB ของเว็บต้นทาง สร้างสองตารางใหม่ ไม่ล้างตาราง users เดิม
3. ตั้ง SCP_NOTIFY_URL และ SCP_NOTIFY_TOKEN ใน environment ของ PHP หรือระบบตั้งค่าฝั่งเซิร์ฟเวอร์ คำสั่ง PowerShell ไม่ได้ทำให้ค่าเข้า PHP-FPM โดยอัตโนมัติ ต้องตั้งในบริการที่รันเว็บจริง
4. ใน bootstrap หลัง require config/db/session และตรวจ CSRF/บัญชี สร้าง SCPNotify กับ SCPNotifyIntegration โดยส่ง $pdo เดิมเข้าไป
5. เพิ่ม route POST เริ่มเชื่อมและ route POST ตรวจสถานะ เรียก begin/confirm ด้วยบัญชีใน session ที่ยืนยันเจ้าของแล้ว ส่ง connectUrl ให้หน้าเว็บเปิด
6. สำหรับ Refer หาจุดใน api/book.php หลัง INSERT booking สำเร็จ ใช้ $userId เจ้าของการจองและ $bookingId ที่บันทึกจริง เพิ่ม enqueue ก่อน commit ภายใน transaction เดียวกับการจอง ถ้าของเดิมไม่ได้ใช้ transaction ให้จัด transaction ครอบ INSERT และ outbox ก่อน
7. คัดลอก bootstrap.example.php และ worker.php ไปในโฟลเดอร์ private เดียวกัน ตั้ง SCP_PDO_DSN เช่น mysql:host=127.0.0.1;dbname=YOUR_DB;charset=utf8mb4 พร้อม SCP_PDO_USER และ SCP_PDO_PASSWORD ใน environment ของ cron แล้วรัน php /PRIVATE-PATH/worker.php ทุกนาที ไฟล์นี้ใช้ CLI เท่านั้น ไม่เปิดให้สั่งผ่าน URL
8. ในหน้าเว็บเพิ่มปุ่มสร้างลิงก์/เปิด SCP/ตรวจการเชื่อมต่อ โดยใช้ CSRF ตามเว็บเดิม ตัวอย่างไม่ให้ user เลือกผูกชื่อคนอื่น

ตัวอย่างตำแหน่งคิวอยู่ใน routes.example.php เป็น comment เพื่อให้คุณต่อกับ transaction เดิมอย่างตั้งใจ อย่าเพียงเอา comment ออกถ้ายังไม่มีตัวแปรจริง โค้ดจะหยุดเมื่อไม่มี PDO/currentUserId ส่วน begin/confirm ไม่ส่งข้อความทันที การส่งจริงอยู่ใน worker หลัง commit

จุดแก้ข้อความ PHP อยู่ integration.php ตรง implode("\n", [...]) และ title ใน payload ผู้ยังไม่เชื่อม enqueue คืน false ให้เว็บแสดงคำแนะนำเชื่อม ไม่ส่งแทนแอดมิน งาน needs-review ต้องตรวจ token/ผู้รับ/URL ก่อน retry

## 9. IPD / Next.js — จุดติดตั้งที่ตรงกับโครงการ

ให้ทำบนสำเนา/staging ก่อน ไฟล์ตัวอย่างอ้างอิง IPD ที่อ่านจาก C:\test\IPD ไม่ได้วางทับให้ในรอบนี้ หากรุ่นจริงต่างกันต้องตรวจ schema และ route wrapper ก่อน

1. สำรองฐานข้อมูลและเพิ่ม model สองตัวจาก workshop/ipd/schema.prisma.txt ท้าย web/prisma/schema.prisma อย่าแทนทั้งไฟล์
2. ในโฟลเดอร์ web รันคำสั่งสร้าง migration บนฐานข้อมูลพัฒนา ตรวจ SQL และ generate client ส่วน production ใช้ migration ที่ตรวจแล้วผ่าน deploy ไม่ใช้ db reset

```text
npx prisma migrate dev --name add_scp_notify
npx prisma generate
npm run typecheck
```

3. คัดลอก scp-notify.ts ไป web/src/server/scp-notify.ts ตั้ง env สองค่าที่บริการ Next.js ใช้ แล้ว restart ตามวิธี deploy ของ IPD
4. สร้าง web/src/app/api/profile/scp-link/route.ts จาก route.ts.example ใช้ route wrapper เดิมซึ่งอ่าน user.userId จาก session ไม่อ่านรหัสผู้รับจาก request body
5. คัดลอก ProfileScpLink.tsx เป็น web/src/components/profile-scp-link.tsx แล้ว import ใน web/src/app/(app)/profile/page.tsx และเพิ่ม <ProfileScpLink /> ภายใน JSX ของหน้า ไม่วาง component ไว้นอก return
6. เพิ่ม queueScp ใน transaction ของเหตุการณ์ที่ต้องการ ตัวอย่างผลอนุมัติลาให้ใช้เจ้าของใบลา ไม่ใช้บัญชีหัวหน้าที่กดอนุมัติเป็นผู้รับ

```ts
import { queueScp } from '@/server/scp-notify';

// tx คือ transaction เดียวกับที่อัปเดตผลใบลา และ l คือใบลาที่ตรวจสิทธิ์แล้ว
const recipient = await tx.user.findUnique({
  where: { id: l.staff.userId }, select: { displayName: true },
});
await queueScp(tx, {
  userIds: [l.staff.userId],
  eventId: 'leave:' + l.id + ':approved',
  title: 'อนุมัติวันลาแล้ว',
  body: [
    'สวัสดีครับ คุณ' + (recipient?.displayName || 'ผู้ใช้งาน'),
    'คำขอลาของคุณได้รับอนุมัติแล้ว',
    '',
    'ตรวจสอบวันที่และรายละเอียดในระบบ IPD ได้เลยครับ',
  ].join('\n'),
  url: 'https://YOUR-IPD-ORIGIN/me/off',
});
```

ต้องตรวจ l.staff.userId ไม่เป็น null ก่อนใช้ตัวอย่าง ถ้าไม่มีบัญชีเจ้าของให้ข้ามการส่ง และแทน YOUR-IPD-ORIGIN ด้วย origin จริงที่สร้างช่องทางไว้ ไฟล์ leaves.ts เดิมที่ตรวจมีการอัปเดตและเรียก notify แยกขั้นตอน การเพิ่มคิวที่รับประกันความสอดคล้องต้องย้าย update + queue ให้อยู่ใน prisma.$transaction เดียวกัน ไม่แทรก tx ที่ยังไม่มีตัวแปร

7. ตั้ง scheduler ภายในเซิร์ฟเวอร์เรียก flushScp ทุกนาที รอให้ invocation ก่อนหน้าจบก่อนเริ่มถัดไป (หรือใช้ scheduler ที่มีอยู่) ไม่พึ่ง setTimeout 150 มิลลิวินาทีเพื่อยืนยัน commit และไม่เปิด worker ผ่าน route สาธารณะ
8. ทดสอบ migrate/typecheck/build และ ก/ข แยกบัญชี มี mapping, ไม่เชื่อม, ถอนสิทธิ์, retry, worker restart ก่อนขึ้น production ตัวอย่าง TypeScript ในชุดนี้ตรวจ syntax แล้ว แต่ยังไม่ typecheck กับ Prisma model ใหม่หรือทดสอบฐานข้อมูล IPD จริง

SCP เป็นอีกช่องทางหนึ่ง LINE/MOPH เดิมไม่ได้หยุดเอง ผู้เข้าเงื่อนไขหลายช่องทางอาจได้หลายข้อความ ต้องตั้งทางรับให้ผู้ใช้เข้าใจ

## 10. LINE / MOPH / Telegram — ตัวอย่างการส่งออก

workshop/external/channels.mjs เป็นตัวอย่าง sender ฝั่ง Node สำหรับผู้รับที่บริการต้นทางผูกแล้ว ไม่ใช่ระบบสมัครรับครบวงจรและไม่ใช่ gateway ที่ติดตั้งใน SCP โดยอัตโนมัติ

LINE: ใช้ LINE OA Messaging API, channel access token ของ OA และ LINE user ID ที่ผูกกับบัญชีพนักงานแล้ว เรียก sendLine({token, lineUserId, text: body}) จาก backend หลัง commit ใน Refer ใช้ mapping users.line_uid เดิม; ใน IPD ใช้ LineConnection อย่านำ recipientId ของ SCP มาใช้แทน LINE ID

MOPH: ใช้ sendMoph({baseURL, clientKey, secretKey, cid, title, text, detailURL}) กับบัญชีบริการที่ได้รับสิทธิ์ รูปแบบ JSON อ้างอิง IPD ที่ตรวจ ไม่ยืนยันว่าทุกหน่วยงานใช้ credential/contract เดียวกัน ผู้รับต้องตรวจเจ้าของและสิทธิ์ตามระบบองค์กร ไม่ใช้เลขบัตรที่ใครกรอกก็ได้เป็นหลักฐานยืนยันตัวตน

Telegram: สร้างบอตของตนในบริการ Telegram ให้ผู้ใช้เริ่มคุยกับบอต แล้วผูก private chat ID กับบัญชีที่ยืนยันแล้ว จากนั้นเรียก sendTelegram({token, chatId, text: body}) ตัวอย่าง sender ปฏิเสธ group chat ID เพื่อใช้ส่วนตัว 1:1 การผูก chat ID ด้วยลิงก์/รหัสและตรวจ webhook ยังต้องพัฒนา ไม่ควรเปิดให้ผู้ใช้กรอก chat ID ของผู้อื่นเอง

สำหรับช่องทางภายนอก การ timeout อาจเกิดหลังบริการรับข้อความแล้ว ตัวอย่าง sender ไม่ได้ทำ idempotency ครบทุกบริการ ห้ามใส่ retry อัตโนมัติแล้วอ้างว่าจะไม่ซ้ำ ต้องใช้วิธีกันซ้ำที่บริการนั้นรองรับหรือให้ผู้ดูแลตรวจสถานะ ตัวอย่าง SCP มี eventId รองรับในระบบของเราเอง

อ้างอิงหลัก: https://developers.line.biz/en/reference/messaging-api/ และ https://core.telegram.org/bots/api#sendmessage ส่วน MOPH ให้อ้างเอกสารที่หน่วยงานได้รับพร้อมสิทธิ์บริการและซอร์ส IPD ไม่แจกกุญแจจริงในชุดสอน

## 11. บอต 1:1 และการสนทนา

1. เข้า /bots/admin เลือกช่องทาง IPD หรือ Refer ตั้งบอตหนึ่งตัวต่อช่องทาง
2. ตั้งข้อความต้อนรับ เช่น สวัสดีครับ ผมเป็นบอตแจ้งเตือนเวรของคุณ และปุ่มสูงสุด 6 ปุ่ม ตัวข้อความต้อนรับเป็นค่าคงที่ ไม่ได้แทนชื่อผู้ใช้ด้วย placeholder อัตโนมัติ
3. ปุ่ม “เวรของฉัน” เปิดหน้าเว็บที่ตรวจ session ผู้ใช้ต้นทาง เช่น /my.php หรือ /me/roster; ปุ่ม “ช่วยเหลือ” ตอบข้อความติดต่อแอดมิน
4. เมื่อพนักงานเชื่อมบัญชีและได้รับข้อความจาก API ระบบเปิดห้องบอตส่วนตัวให้ ชื่อทักทายที่ต้องเฉพาะคนให้ใส่ใน body ที่ต้นทางส่ง ไม่ใส่ {{name}} แล้วคาดว่าระบบจะแทนค่าเอง
5. ปัจจุบันเป็นบอตเมนู/กฎ ไม่ใช่ AI อ่านเวรโดยอัตโนมัติ ถ้าต้องการพิมพ์ถามข้อมูลจริง ต้องเพิ่ม API ที่ตรวจผู้ถามและสิทธิ์ และตัวประมวลผลคำถามเพิ่มเติม

สำหรับผู้ใช้ ก/ข เป็นคนละห้อง ผู้ใช้คนอื่นไม่เห็นข้อความข้ามกัน การแจ้ง “เปิดรอบใหม่” ถึงหลายคนให้ต้นทางเลือกกลุ่มที่มีสิทธิ์และส่งทีละ recipient พร้อม eventId แยกคน ไม่เปิดห้องกลุ่มเพื่อรวมข้อมูลส่วนตัว

## 12. ตรวจรับ แก้ปัญหา และสิ่งที่ยังไม่ได้ทดสอบจริง

| สิ่งที่ตรวจ | ผลที่ควรได้ |
|---|---|
| ชื่อมี newline หรือชื่อซ้ำ | ชื่อทักทายเป็นบรรทัดเดียว ผู้รับเลือกจาก ID ไม่ใช่ชื่อ |
| ส่งเรื่องเดียวซ้ำ/เครือข่ายขาด | SCP ใช้ payload/eventId เดิม ไม่มีข้อความใหม่จากการเปลี่ยน ID |
| บัญชีไม่เชื่อม | ไม่ส่งแทนผู้ดูแล; บางตัวอย่างรอคิว บางตัวข้ามโดยคืน false |
| API 404 ถอนสิทธิ์ | หยุดงานนั้นและให้ตรวจ/เชื่อมใหม่ ไม่สลับผู้รับของ payload ที่ตรึงแล้ว |
| API 401/400/409 | ตรวจ token, origin, ข้อมูล และเนื้อหาเดิม ไม่ retry รัว |
| โทรศัพท์ไม่เด้ง แต่มีใน inbox | ตรวจสิทธิ์แจ้งเตือนและอุปกรณ์; accepted ไม่ได้แปลว่าอ่านแล้ว |
| เปิด portal แล้ว Google ไม่มีอีเมล | ตรวจ Execute as / allowed / นโยบายองค์กร ไม่ใช้ช่องกรอกเองแทน |

ตัวอย่าง Node, แม่แบบข้อความ, portal และ Forms ตรวจด้วยแบบจำลอง/automated tests ใน workspace ไม่ส่งข้อมูลออกจริง ตัวอย่าง PHP ยังไม่มี runtime ให้รัน; IPD ต้อง typecheck หลังเพิ่ม schema และทดสอบ staging; Google ต้อง deploy และยืนยันสิทธิ์จริง; LINE/MOPH/Telegram ตรวจ payload แบบจำลองเท่านั้น ไม่ใช้ token จริงส่งทดสอบให้ใครในรอบนี้

ไฟล์ source ในภาคผนวกมีเลขบรรทัดให้ค้นตามไฟล์จริง ลำดับที่แนะนำคือทดลอง Forms หรือ CLI หนึ่งคนก่อน ต่อด้วยสองคน จากนั้นค่อยเชื่อม event/transaction และบอต ไม่จำเป็นต้องติดตั้งทุกภาษาในเว็บเดียว
