// ใช้เฉพาะ CLI ของแอดมิน ไม่เปิดไฟล์นี้เป็น API สาธารณะ
import { FileStore, NotifyService } from './service.mjs';
const [command, userId, name = 'ผู้ใช้งาน', recordId = 'DEMO-001'] = process.argv.slice(2);
try {
  const service = new NotifyService(new FileStore(process.env.SCP_DATA_FILE || './private/scp-notify.json'));
  if (command === 'connect') {
    const result = await service.connect(userId);
    console.log('ให้เจ้าของบัญชีนี้เปิดและยืนยันภายใน 10 นาที:', result.connectUrl);
  } else if (command === 'confirm') {
    console.log(await service.confirm(userId));
  } else if (command === 'send') {
    console.log(service.enqueue({
      userId, name, recordId, type: 'booking.created', subject: 'จองเวรสำเร็จ',
      date: '25 พฤศจิกายน 2569 เวลา 08:00–16:00',
      detail: ['หน่วยงาน: หอผู้ป่วยใน', 'สถานะ: บันทึกแล้ว', '', 'กรุณาตรวจสอบรายละเอียดในระบบ'].join('\n'),
    }));
    console.log(await service.flush());
  } else if (command === 'flush') console.log(await service.flush());
  else throw new Error('ใช้ connect USER / confirm USER / send USER "ชื่อ" RECORD-ID / flush');
} catch (error) { console.error(error.message); process.exitCode = 1; }
