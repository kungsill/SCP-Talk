// ใช้คู่กับ SelfService.gs สำหรับเว็บ Apps Script ที่ไม่ใช่ Google Forms
// เรียกจาก server หลังตรวจสิทธิ์และบันทึกรายการจริงแล้ว ห้ามเปิด function นี้ให้ client เรียกด้วย ownerEmail ตามใจ
function queueBusinessEvent_(record) {
  const email = String(record.ownerEmail || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !record.id) throw new Error('ต้องมีเจ้าของรายการที่ตรวจแล้วและรหัสรายการ');
  const name = String(record.ownerName || 'ผู้ใช้งาน').replace(/[\r\n]/g, ' ').slice(0, 80);
  const job = {
    email: email, eventId: 'booking.created:' + String(record.id) + ':' + email,
    title: 'จองเวรสำเร็จ',
    body: ['สวัสดีครับ คุณ' + name, 'บันทึกการจองเวรของคุณแล้ว', '',
      'วันและเวลา: ' + String(record.dateLabel), 'รายละเอียด: ' + String(record.detail || ''), 'ขอบคุณครับ'].join('\n'),
    url: String(record.url || ''), state: 'waiting',
  };
  if (job.eventId.length > 190 || job.body.length > 4000) throw new Error('ข้อความ/รหัสยาวเกินกำหนด');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const p = PropertiesService.getScriptProperties(); const key = portalKey_('business', job.eventId);
    const old = p.getProperty(key);
    if (old) {
      const saved = JSON.parse(old);
      for (const field of ['email', 'eventId', 'title', 'body', 'url']) {
        if (saved[field] !== job[field]) throw new Error('eventId เดิมมีเนื้อหาต่างกัน');
      }
    } else p.setProperty(key, JSON.stringify(job));
  } finally { lock.releaseLock(); }
}

// Trigger เรียกเองทุก 5 นาที ไม่รับชื่อ/ข้อความจาก browser
function businessRetryPending() {
  const lock = LockService.getScriptLock(); if (!lock.tryLock(1000)) return;
  try {
    const p = PropertiesService.getScriptProperties(); const all = p.getProperties(); let attempted = 0;
    for (const key of Object.keys(all).filter(k => k.indexOf('SCP_BUSINESS_') === 0)) {
      if (attempted >= 10) break;
      const job = JSON.parse(all[key]); if (job.state !== 'waiting') continue;
      const recipientKey = portalKey_('recipient', job.email); const recipient = p.getProperty(recipientKey);
      if (!recipient) continue;
      job.recipientId = job.recipientId || recipient; p.setProperty(key, JSON.stringify(job)); attempted++;
      try {
        portalRequest_('post', '/send', { recipientId: job.recipientId, eventId: job.eventId, title: job.title, body: job.body, url: job.url });
        job.state = 'sent'; // เก็บ marker เพื่อไม่เปลี่ยนเนื้อหาเหตุการณ์เดิม
      } catch (error) {
        if (error.status === 404) {
          job.state = 'needs-link';
          if (p.getProperty(recipientKey) === job.recipientId) p.deleteProperty(recipientKey);
        } else if ([400,401,403,409].indexOf(error.status) >= 0) job.state = 'needs-review';
        // timeout/5xx: คง waiting ใช้ payload เดิมเมื่อ Trigger ลองอีกครั้ง
      }
      p.setProperty(key, JSON.stringify(job));
    }
  } finally { lock.releaseLock(); }
}

function installBusinessTrigger() {
  const p = PropertiesService.getScriptProperties();
  const admins = String(p.getProperty('SCP_ADMIN_EMAILS') || '').toLowerCase().split(',').map(s => s.trim());
  const email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  if (!email || !admins.includes(email)) throw new Error('สำหรับแอดมินที่กำหนดเท่านั้น');
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'businessRetryPending')) {
    ScriptApp.newTrigger('businessRetryPending').timeBased().everyMinutes(5).create();
  }
}
