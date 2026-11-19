// 01: แปลงชื่อ/ข้อมูลสั้นให้เป็นบรรทัดเดียว ป้องกันชื่อทำให้รูปแบบข้อความเพี้ยน
export const oneLine = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim();

// 04: ฟังก์ชันนี้จัดข้อความอย่างเดียว ไม่ค้นหาหรือเปลี่ยนผู้รับ
export function buildMessage({ name, subject, date, detail = '', footer = 'ขอบคุณครับ' }) {
  const lines = [
    `สวัสดีครับ คุณ${oneLine(name) || 'ผู้ใช้งาน'}`, // 07: บรรทัดทักทาย
    oneLine(subject),                                 // 08: เรื่องที่แจ้ง
    date ? `วันและเวลา: ${oneLine(date)}` : '',        // 09: วันและเวลา
    '',                                              // 10: เว้นหนึ่งบรรทัด
    String(detail).replace(/\r\n/g, '\n'),           // 11: รายละเอียดยาวขึ้นหลายบรรทัดได้
    footer,                                          // 12: ข้อความท้าย
  ];
  const body = lines.join('\n');                      // 14: ใช้ newline จริง ไม่ใช่ตัวอักษร \\n
  if (body.length > 4000) throw new Error('ข้อความเกิน 4000 ตัวอักษร แยกเหตุการณ์หรือใส่ลิงก์รายละเอียด');
  return body;
}
