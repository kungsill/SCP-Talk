# เชื่อมเว็บไซต์กับ SCP Notify

**ชุดสอนติดตั้งพร้อมโค้ดเต็มและเลขบรรทัด:** [เริ่มอ่านทีละแนวทาง](workshop/START-HERE.md) · [คู่มือ HTML พร้อมทดลองข้อความหลายบรรทัด](../../docs/manual/scp-notify-workshop.html) · [PDF](../../docs/manual/สอนติดตั้ง%20SCP%20Notify%20พร้อมโค้ดและคำอธิบาย.pdf) · [ชุดไฟล์ ZIP](../../docs/manual/SCP-Notify-Workshop.zip) มีตัวอย่างหน้า Google เชื่อมบัญชีด้วยตนเอง, คิว Apps Script/Node/PHP/IPD และ sender ภายนอกพร้อมข้อจำกัด ไม่เปลี่ยนระบบจริงให้อัตโนมัติ

ชุดฝึกติดตั้งทีละวิธีพร้อมโค้ดและคำอธิบายรายบรรทัด (Google Forms สองแบบ, PHP, Node.js, ห้องบอต, LINE/Telegram/MOPH, ข้อความหลายบรรทัด): โฟลเดอร์ [workshop/](workshop/) · [คู่มือ HTML](../../docs/manual/notify-workshop.html) · [PDF 10 หน้า](../../docs/manual/คู่มือชุดฝึกติดตั้ง%20SCP%20Notify.pdf) สร้างด้วย `node tools/notify/build-manual.mjs --workshop` ทดสอบด้วย `node --test tools/notify/workshop/workshop.test.mjs`

IPD (Next.js/Node.js): [MOPH Alert และ LINE OA แบบรหัสผูกบัญชี 6 หลัก พร้อมแนวทางเพิ่ม SCP](ipd-notify-connection.md) · [คู่มือเสริม PDF](../../docs/manual/คู่มือเสริม%20IPD%20Notify%20สำหรับแอดมิน.pdf) สร้าง PDF ด้วย `node tools/notify/build-manual.mjs --ipd`

สำหรับผู้ดูแล: [คู่มือรวมทุกวิธีฉบับ 10 หน้า](../../docs/manual/scp-notify-admin.html) · [PDF](../../docs/manual/คู่มือแอดมิน%20SCP%20Notify%20และการเชื่อมต่อทุกวิธี.pdf) · [ชุดตัวอย่าง ZIP](../../docs/manual/SCP-Notify-Admin-Examples.zip) แนบไว้ในคลังความรู้ “คู่มือสำหรับงาน HRD และผู้ดูแล” บนระบบแล้ว สร้าง PDF ฉบับรวมด้วย `node tools/notify/build-manual.mjs --admin`

ตัวอย่างจากเว็บ PHP Refer ที่ใช้อยู่: [วิธีเชื่อม LINE เดิมและแนวทางเพิ่ม SCP Talk รายบุคคล](refer-line-connection.md)

คู่มือสอน Google Apps Script ทั้งสองวิธี (แอดมินช่วยเชื่อม / ออกแบบให้พนักงานเชื่อมเอง) พร้อมตัวอย่าง Refer ส่งแยกพนักงาน: [อ่านคู่มือ HTML](../../docs/manual/scp-notify-google-apps-script.html) หรือ [ดาวน์โหลด PDF](../../docs/manual/คู่มือ%20SCP%20Notify%20กับ%20Google%20Apps%20Script.pdf) วิธีพนักงานเชื่อมเองยังต้องพัฒนาหน้าและระบบผูกบัญชีในเว็บต้นทาง สร้าง PDF ใหม่ได้ด้วย `node tools/notify/build-manual.mjs`

Google Forms: ตัวอย่างพร้อมขั้นตอนสำหรับส่งยืนยันรายบุคคลอยู่ที่ [google-forms-example.md](google-forms-example.md) และโค้ดที่คัดลอกไป Apps Script ได้อยู่ที่ [GoogleFormsExample.gs](GoogleFormsExample.gs)

ตัวเชื่อม PHP และ Node.js เรียก API เดียวกัน ใช้กับระบบจองเวรรีเฟอร์ วัน off และเว็บไซต์อื่นได้ โดยไม่ต้องย้ายเว็บไซต์เข้ามาใน SCP Talk

## เตรียมเว็บไซต์

ผู้ดูแลองค์กรเปิดเมนู `จัดการ › SCP Notify` (มือถือ: `พื้นที่ทำงาน › SCP Notify`) หรือ `/notify/admin` ใส่ชื่อและลิงก์เว็บไซต์เต็มได้ เช่น `https://refer.example.com/bookings` ระบบเลือกโดเมนให้อัตโนมัติ กด **สร้างช่องทางแจ้งเตือน** จะได้กุญแจ `scpn_...` แสดงครั้งเดียวพร้อมปุ่มคัดลอกชุดตั้งค่า เก็บไว้ใน environment ของเซิร์ฟเวอร์ต้นทาง:

```text
SCP_NOTIFY_URL=https://talk.kpsnana.com
SCP_NOTIFY_TOKEN=scpn_...
```

แต่ละเว็บไซต์ใช้กุญแจแยกกัน โดเมนต้องเป็น HTTPS และข้อความเปิดลิงก์ได้เฉพาะโดเมนที่ลงทะเบียนไว้ ไม่รวมโดเมนย่อยโดยอัตโนมัติ กุญแจนี้ส่งข้อความแชตทั่วไป ลงเวลา หรือใช้แทนบัญชีพนักงานไม่ได้ หากกุญแจสูญหายให้กด **สร้างกุญแจใหม่** ในหน้าจัดการ แล้วอัปเดตกุญแจที่เว็บไซต์ต้นทาง ผู้รับเดิมยังเชื่อมอยู่

ปุ่ม **ส่งทดสอบให้ฉัน** ส่งเฉพาะเข้าบัญชีผู้ดูแลที่กด ใช้ตรวจการรับข้อความใน SCP Talk ไม่ใช่การทดสอบว่าเว็บต้นทางติดตั้งตัวเชื่อมแล้ว หน้ารายการแสดงจำนวนการเชื่อมบัญชี จำนวนข้อความที่รับจากต้นทาง และเวลารับล่าสุด ข้อความทดสอบไม่รวมในยอดรับจากเว็บไซต์

## ขั้นตอนปุ่มรับแจ้งเตือน

1. ผู้ใช้เข้าสู่ระบบของเว็บต้นทาง แล้วกด **รับแจ้งเตือนผ่าน SCP Talk**
2. Backend ต้นทางอ่านรหัสผู้ใช้จาก session ที่ตรวจสอบแล้ว เรียก `connect(externalId)` และเก็บ connection ID ผูกกับ session/บัญชีผู้ใช้ ส่งเฉพาะ `connectUrl` กลับให้เบราว์เซอร์เปิด
3. ผู้ใช้เข้าสู่ SCP Talk ตรวจชื่อเว็บและบัญชีต้นทาง แล้วกด **ยืนยันรับแจ้งเตือน** ลิงก์ใช้ได้ครั้งเดียวภายใน 10 นาที
4. เมื่อกลับมายังเว็บต้นทาง ให้ backend เรียก `status(connectionId)` ของบัญชีนั้น เมื่อได้ `status: connected` ให้เก็บ `recipientId` ในฐานข้อมูลของผู้ใช้
5. เมื่อการจอง/การอนุมัติสำเร็จแล้ว ให้ backend ส่งข้อความโดยใช้ recipient ID ที่เก็บไว้ ผู้ใช้ถอนการเชื่อมต่อได้ที่ SCP Notify

เส้นทาง connect/status ของเว็บไซต์ต้นทางต้องตรวจ session และสิทธิ์เจ้าของบัญชี ป้องกัน CSRF ตามระบบเดิม ห้ามให้ผู้ใช้กรอกรหัสบัญชีอื่นแล้วนำไปเชื่อม หรือเปิด proxy ที่รับ recipient ID จากบุคคลทั่วไป กุญแจอยู่ฝั่งเซิร์ฟเวอร์เท่านั้น

## Node.js

Node.js 22+; ไม่ต้องลง package เพิ่ม

```js
import { SCPNotify } from './client.mjs';
const notify = new SCPNotify(process.env.SCP_NOTIFY_URL, process.env.SCP_NOTIFY_TOKEN);

// ใน route ของ backend ที่ตรวจ session และ CSRF แล้ว:
const connection = await notify.connect(String(session.userId));
// เก็บ connection.id ผูกกับ session นี้ แล้วเปิด connection.connectUrl

const state = await notify.status(savedConnectionId);
// เมื่อ state.status === 'connected': เก็บ state.recipientId ของผู้ใช้คนนี้

// หลังบันทึกการจองลงฐานข้อมูลสำเร็จแล้ว:
await notify.send({
  recipientId: savedRecipientId,
  eventId: `booking:${booking.id}:created`,
  title: 'จองเวรสำเร็จ',
  body: 'ตรวจสอบวันและเวลาที่เว็บไซต์จองเวร',
  url: `https://refer.example.com/bookings/${booking.id}`,
});
```

## PHP

PHP 8+ เปิด extension cURL

```php
require_once 'SCPNotify.php';
$notify = new SCPNotify(getenv('SCP_NOTIFY_URL'), getenv('SCP_NOTIFY_TOKEN'));

// ใน route ที่ตรวจ session และ CSRF แล้ว:
$connection = $notify->connect((string) $_SESSION['user_id']);
// เก็บ $connection['id'] กับบัญชีนี้ แล้วเปิด $connection['connectUrl']
$state = $notify->status($savedConnectionId);
// เมื่อ connected: เก็บ $state['recipientId'] ไว้กับบัญชีนี้

$notify->send(
    $savedRecipientId,
    'booking:' . $bookingId . ':created',
    'จองเวรสำเร็จ',
    'ตรวจสอบวันและเวลาที่เว็บไซต์จองเวร',
    'https://refer.example.com/bookings/' . rawurlencode((string) $bookingId)
);
```

ตัวอย่างเป็นจุดเชื่อมกับ session/ฐานข้อมูลของเว็บไซต์จริง ตัวแปรเช่น savedRecipientId ต้องอ่านจากข้อมูลของผู้ใช้ที่เว็บไซต์ตรวจสอบแล้ว

## สถานะและการส่งซ้ำ

- HTTP 202 / `status: accepted`: เก็บข้อความในกล่องแจ้งเตือน SCP Talk แล้ว ไม่ใช่การรับรองว่ามือถือแสดง push หรือผู้ใช้เปิดอ่านแล้ว
- ใช้ `eventId` เดิมกับเนื้อหาเดิมเมื่อลองส่งใหม่ จะได้ notification ID เดิมและ `duplicate: true` ถ้าใช้ ID เดิมกับเนื้อหาต่างกันจะได้ 409
- 401: กุญแจไม่ถูกต้องหรือถูกปิด; 404: ผู้รับไม่เชื่อมแล้ว/ไม่มีสิทธิ์; 400: ข้อมูลหรือลิงก์ไม่ถูกต้อง
- 429/5xx หรือ timeout: เก็บงานรอส่งฝั่งต้นทางแล้วลองใหม่โดยใช้ event ID เดิม เว้นช่วงและเพิ่มเวลารอ อย่าสร้าง ID ใหม่ในแต่ละครั้งที่ลองส่ง
- รุ่นแรกจำกัดคำขอรวมต่อเว็บไซต์ 120 ครั้งต่อนาที รวมการตรวจสถานะ ให้ตรวจเมื่อผู้ใช้กลับมายังเว็บ ไม่ polling ต่อเนื่องจากทุกเบราว์เซอร์
- การเตือนเมื่อปิดเว็บขึ้นกับ Web Push/Android push และสิทธิ์บนอุปกรณ์ เนื้อหาจริงเก็บใน SCP Talk ส่วน push ใช้ข้อความแจ้งเตือนทั่วไป

รุ่นนี้ยังไม่เชื่อมเว็บไซต์จริงอัตโนมัติ ต้องใส่ปุ่มและเรียกตัวเชื่อมจากซอร์สของแต่ละเว็บไซต์ก่อน

## รับข้อความในห้องบอต

ผู้ดูแลสร้างบอตของเว็บไซต์ที่ `จัดการ › บอตแชต` ได้ เมื่อบอตเปิดใช้งาน API ส่งข้อความเดิมจะเก็บข้อความในห้องส่วนตัวของผู้รับและกระดิ่งจะพาเข้าห้องนั้น ไม่ต้องเปลี่ยนกุญแจหรือ recipient ID ใช้ event ID เดิมเมื่อลองส่งซ้ำตามเดิม ดูรายละเอียดใน `docs/17-chat-bots.md`
