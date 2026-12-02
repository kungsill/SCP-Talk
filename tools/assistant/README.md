# น้องชมพู: ตัวเชื่อมเวรและร่างคำขอที่ให้เจ้าของยืนยัน

รอบนี้เพิ่มกลุ่มทดลอง, อ่านเวร IPD/Refer ตามบัญชี, รับ Notify ในห้อง AI ส่วนตัว และเตรียมร่าง off/แลกเวร ก่อนผู้ใช้เข้าบัญชี IPD ตรวจและยืนยันบันทึกเอง ไม่ได้ให้โมเดลอนุมัติลา/เปลี่ยนตารางโดยอัตโนมัติ งานค้นเว็บ KKU + Wikipedia ยังพักไว้

## การเชื่อมต่อและกุญแจ

- SCP Talk เซ็นคำขอ JSON ด้วย HMAC SHA256: timestamp + newline + nonce + newline + raw JSON
- ใส่ secret สุ่มอย่างน้อย 32 ตัวอักษรเดียวกันบนสองฝั่ง ผ่าน env `SCP_ASSISTANT_BRIDGE_IPD` หรือ `SCP_ASSISTANT_BRIDGE_REFER` ไม่ใช้ token ของ LINE/MOPH/SCP Notify แทนและไม่ใส่ในหน้าเว็บ
- มี TTL timestamp 2 นาทีและ nonce ใช้ครั้งเดียว ตัวเชื่อมเลือก actor จากบัญชีที่แอดมิน SCP ยืนยันกับเจ้าหน้าที่ ไม่เชื่อชื่อหรือรหัสที่โมเดลเขียน
- SCP Talk ตั้ง URL ตัวเชื่อมคงที่ ไม่รับ URL จากคำถาม ไม่ตาม redirect และตรวจ actor ของคำตอบ
- localhost HTTP ใช้ได้เฉพาะ loopback ระหว่างเซิร์ฟเวอร์ในเครื่องเดียวกัน ใช้ HTTPS สำหรับปลายทางอื่น

## ติดตั้ง IPD

ไฟล์ใน `ipd/`:

| ไฟล์ | วางที่ต้นทาง |
|---|---|
| scp-assistant-bridge.ts | web/src/server/scp-assistant-bridge.ts |
| bridge-route.ts | web/src/app/api/scp-assistant/route.ts |
| review-route.ts | web/src/app/api/profile/scp-assistant-draft/route.ts |
| ReviewPage.tsx | web/src/app/(app)/assistant-review/page.tsx |
| schema.prisma.txt | เพิ่ม 4 models ท้าย web/prisma/schema.prisma ไม่แทนทั้งไฟล์ |
| migration.sql | prisma/migrations/20261119000100_scp_assistant/migration.sql |

1. สำรองโค้ดและฐานข้อมูลก่อนติดตั้ง
2. เพิ่ม optional parameter `assistantAddDate?: string` ที่ท้ายฟังก์ชัน `saveMyOffRequests` ใน `web/src/server/requests.ts` และเพิ่มบล็อกด้านล่างทันทีหลัง `await lockStaffPeriod(tx, periodId, staff.id)` ภายใน transaction ของฟังก์ชันนั้นเท่านั้น:

```ts
if (assistantAddDate !== undefined) {
  if (!isDateKey(assistantAddDate)) throw badRequest('วันที่ไม่ถูกต้อง');
  const current = await tx.offRequest.findMany({
    where: { periodId, staffId: staff.id, status: 'ACTIVE' },
  });
  input = { dates: [...new Set([...current.map(o => toDateKey(o.date)), assistantAddDate])] };
}
```

ส่วนนี้ทำให้เพิ่มวัน off ภายใน lock เดิม ไม่แทนคำขอของผู้ใช้ด้วยชุดวันที่เก่าที่อ่านก่อนหน้า กติกาโควตา รอบเปิดรับ ความจุต่อวัน และวันลายังใช้ validation เดิม

3. ตั้ง `SCP_ASSISTANT_BRIDGE_IPD` ในบริการ IPD, `APP_BASE_URL` เป็น URL จริง และ `SCP_ASSISTANT_ALLOW_REQUESTS=true` เมื่อต้องการให้เตรียมร่าง หากไม่เปิด flag ใช้อ่านเวรได้อย่างเดียว
4. บน staging ให้ `prisma migrate deploy`, `prisma generate`, typecheck/build และทดสอบก่อนเปิดใช้บน production ห้ามใช้ db reset
5. ฝั่ง SCP Talk ตั้ง secret env เดียวกัน รีสตาร์ต แล้วเปิด จัดการ → น้องชมพู → ระบบงานและกลุ่มทดลอง เพิ่ม URL `https://YOUR-IPD/api/scp-assistant` ตั้งชนิด IPD และเปิดร่างเมื่อผ่านการทดสอบ
6. ผู้ดูแลตรวจรหัส `User.id` ของเจ้าของบัญชี IPD แล้วจับคู่กับบัญชี SCP Talk ของเจ้าหน้าที่ในหน้าระบบงาน ห้ามจับคู่จากชื่อคล้ายกันอย่างเดียว

ชุดติดตั้งเต็มยังเพิ่ม `scp-notify.ts`, `scp-notify-worker.ts`, API `/api/profile/scp-link` และปุ่ม `ProfileScpLink` ในหน้าโปรไฟล์ IPD ด้วย ให้พนักงานเข้าบัญชี IPD ของตนแล้วเชื่อม Notify ตามขั้นตอนเดิม เมื่อตัวเชื่อม AI เลือกช่องทาง Notify ของ IPD นี้ ระบบใช้บัญชีที่ยืนยันแล้วได้โดยไม่ให้แอดมินกรอกรหัสทุกคน ถ้าพบหลายบัญชีให้ผู้ดูแลตรวจจับคู่เอง

เปิด `SCP_NOTIFY_ENABLED=true` หลัง migrate/generate แล้ว ตั้ง `SCP_NOTIFY_URL` และ `SCP_NOTIFY_TOKEN` เป็นช่องทางเฉพาะ IPD จุดกลาง `lib/notify.ts` บันทึก Notification และ SCP outbox ใน transaction เดียวกัน worker เริ่มจาก instrumentation ทุกนาที แต่ละข้อความทักทายชื่อผู้รับและรายละเอียดหลายบรรทัด ลองส่งซ้ำด้วย event/payload เดิม หากผู้ใช้ถูกระงับหรือถอนการเชื่อมจะหยุดงานที่เกี่ยวข้อง

### พนักงานใช้งาน

เปิดแชตน้องชมพู → เวรและคำขอของฉัน → เลือก IPD / วันที่ → ดูเวรหรือสร้างร่าง → อ่านสรุป → ยืนยันร่าง → เปิด IPD ด้วยบัญชีเจ้าของร่าง → ตรวจและกดยืนยันบันทึก

- OFF เป็นความต้องการวันหยุด ไม่ใช่วันลาที่อนุมัติ
- SWAP เป็นคำขอที่รอคู่แลกและหัวหน้าตามกติกาเดิม ไม่เปลี่ยนตารางทางการทันที
- ถ้าคำขอค้าง `processing/needs-review` หลังเครือข่ายหรือกระบวนการขาด ให้ตรวจที่ IPD ก่อน ไม่ยิงบันทึกซ้ำอัตโนมัติ
- กลับมาน้องชมพูกด “ตรวจผลจากต้นทาง” เพื่อรับผลบันทึกในห้องเดียวกัน การกดซ้ำไม่สร้างข้อความผลซ้ำ

## ติดตั้ง Refer (อ่านการจอง)

1. วาง `refer/scp-assistant.php` ที่ `api/scp-assistant.php` และรัน `refer/schema.sql` ด้วยผู้ดูแลฐานข้อมูลเพื่อสร้าง nonce table ใหม่
2. ตั้ง `SCP_ASSISTANT_BRIDGE_REFER` ฝั่ง PHP และฝั่ง SCP Talk ด้วยค่าสุ่มเดียวกัน ตรวจ PHP PDO MySQL และตั้ง timezone/HTTPS ตามเว็บเดิม
3. เพิ่มตัวเชื่อมชนิด Refer URL `https://refer.kpsnana.com/api/scp-assistant.php` เปิดอ่านเท่านั้น
4. ผู้ดูแลตรวจ `users.id` ที่เป็นของเจ้าหน้าที่แล้วจับคู่กับบัญชี SCP Talk

Refer ใช้ SQL กรอง bookings ตามเจ้าของและช่วงวันที่ รองรับปีที่เก็บ ค.ศ./พ.ศ. โดยไม่แก้ฐานเดิม รุ่นนี้ไม่ได้จอง/โอน/ยกเลิกเวร Refer ผ่าน AI เนื่องจากเส้นทางเขียนเดิมต้องตรวจ ownership ให้ครบก่อน ไม่ใช้ LINE Login แบบเลือกชื่อเองเป็นหลักฐานพิสูจน์ชื่อพนักงาน

## แจ้งเตือนและความรู้

ในหน้าระบบงานเลือกช่องทาง Notify ให้เข้าห้องน้องชมพู ผู้รับยังต้องยืนยันรับแจ้งเตือนจากเว็บนั้น และต้องมีสิทธิ์ใช้ผู้ช่วย หากอยู่นอกกลุ่มทดลองจะใช้กล่องแจ้งเตือน/บอตเดิม ไม่เปิดข้อมูลข้ามคน

เพิ่มคู่มือที่ จัดการ → น้องชมพู → คลังความรู้ กำหนด audience ให้ตรงกับเอกสารต้นทาง คู่มือแอดมินต้องเป็น admins ไม่เปิดให้องค์กรเพียงเพื่อให้ AI ค้นเจอ ข้อมูลเวรตอบตรงจากต้นทาง ไม่ส่งตารางส่วนตัวให้ LLM และในกลุ่มให้เปิดห้องส่วนตัวก่อนดูเวร

## ผลตรวจและขอบเขต

- Go integration ตรวจสิทธิ์กลุ่มทดลอง, mapping, HMAC, actor mismatch, ร่างเจ้าของเท่านั้น, ยกเลิก/เปลี่ยนบัญชี, ผลบันทึก/Notify ไม่ซ้ำ
- Browser ตรวจมือถือ: ดูเวร เตรียมร่าง อ่านสรุป ยืนยัน และเปิดหน้าต้นทาง พร้อม regression AI knowledge/บอต/Notify
- IPD ตรวจ typecheck ด้วย Prisma Client ที่สร้างจาก schema ใหม่ และทดสอบบน PostgreSQL ชั่วคราว: replay, อ่านเฉพาะเวรของตน, ร่างไม่เขียนทันที, OFF คงคำขอเดิมแม้มีการเพิ่มพร้อมกัน, รอบปิด, บัญชีระงับ และ SWAP รอคู่แลกโดยไม่แก้ published assignments
- PHP adapter ต้องทดสอบกับ MySQL และ PHP ของโฮสต์จริงก่อนเปิด ไม่ได้ใช้ข้อมูลรับรองบริการจริงในการทดสอบตัวอย่าง
