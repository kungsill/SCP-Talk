// ตัวอย่างส่งจาก server เท่านั้น ผู้รับต้องผ่านขั้นตอนผูกบัญชีของบริการนั้นแล้ว
// ไม่ได้นำไปเปิด route ที่รับ to/cid/chatId จากบุคคลทั่วไป
async function post(url, headers, payload) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(payload), redirect: 'error', signal: AbortSignal.timeout(15000),
    });
  } catch { throw new Error('เชื่อมบริการแจ้งเตือนไม่สำเร็จ กรุณาตรวจเครือข่าย/ตั้งค่า'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`External notify HTTP ${response.status}`);
  return data;
}
export function sendLine({ token, lineUserId, text }) {
  if (!token || !/^U[a-f0-9]{32}$/i.test(lineUserId)) throw new Error('ต้องใช้ LINE user ID ส่วนตัวที่ผูกแล้ว');
  if (!text || text.length > 5000) throw new Error('ข้อความ LINE ไม่ถูกต้อง');
  return post('https://api.line.me/v2/bot/message/push', { Authorization: 'Bearer ' + token },
    { to: lineUserId, messages: [{ type: 'text', text }] });
}
export async function sendTelegram({ token, chatId, text }) {
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token || '') || !/^\d+$/.test(String(chatId))) throw new Error('ใช้ bot token และ private chat ID ที่ผูกแล้ว');
  if (!text || text.length > 4096) throw new Error('ข้อความ Telegram ไม่ถูกต้อง');
  const result = await post('https://api.telegram.org/bot' + token + '/sendMessage', {}, { chat_id: String(chatId), text });
  if (!result.ok) throw new Error('Telegram ไม่รับข้อความ');
  return { ok: true }; // ไม่คืน token/URL ของคำขอให้ frontend
}
export async function sendMoph({ baseURL, clientKey, secretKey, cid, title, text, detailURL }) {
  const url = new URL(baseURL);
  // จำกัดปลายทางที่พบในโค้ด IPD ถ้าองค์กรใช้บริการอื่นต้องตรวจสิทธิ์/ปลายทางก่อนแก้
  if (url.origin !== 'https://morpromt2c.moph.go.th' || !/^\d{13}$/.test(cid) || !clientKey || !secretKey) throw new Error('ตรวจการตั้งค่า MOPH/ผู้รับที่ได้รับอนุญาต');
  const link = new URL(detailURL); if (link.protocol !== 'https:') throw new Error('ใช้ลิงก์ HTTPS');
  // รูปแบบ JSON นี้อ้างอิง IPD ที่ตรวจ ไม่ใช่หลักฐานว่าบัญชีบริการทุกแห่งรับได้
  const result = await post(url.origin + '/alert/v3.1/messages', { 'client-key': clientKey, 'secret-key': secretKey }, {
    cid: [cid], messages: [{ type: 'text', text: text + '\n' + link.href }], message_title: title,
    message_text: title, message_type: 'HPT',
    message_html: '<p>เปิดตรวจรายละเอียดในระบบต้นทาง</p>',
  });
  if (result.message_code !== 200 && result.message !== 'Success') throw new Error('MOPH ไม่รับข้อความ');
  return { ok: true };
}
