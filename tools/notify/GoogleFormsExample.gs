/**
 * ตัวอย่าง Google Forms -> ยืนยันกลับผู้กรอกแต่ละคนทาง SCP Talk
 * ใช้ใน Apps Script ของเจ้าของฟอร์ม ไม่ต้อง deploy เป็น Web App
 * ก่อนเริ่ม: Google Forms > การตั้งค่า > การตอบกลับ > รวบรวมอีเมล > ยืนยันแล้ว (Verified)
 * Script Properties: SCP_NOTIFY_URL, SCP_NOTIFY_TOKEN, SCP_LINK_EMAIL
 * เริ่มทดสอบทีละคน: createConnection -> เปิดลิงก์และยืนยัน -> confirmConnection
 * จากนั้น installTriggers -> ส่งฟอร์มจริงด้วยอีเมลที่เชื่อมแล้ว
 */
const SCP_FORM_ID = '16FipL4AxB4ZBPEHtCf5UsbRsEj6T3tUHHmV_2qOqYus';
const SCP_TEST_QUESTION = 'Enter your test message';
const SCP_CHANNEL_QUESTION = 'Select the notification channel';
// ชื่อคำถามใช้ตกแต่งข้อความเท่านั้น ผู้รับยังเลือกจากอีเมล Verified
const SCP_NAME_QUESTION = 'ชื่อ-นามสกุล';

// รันจาก editor เพื่อสร้างลิงก์ให้เจ้าของอีเมลใน SCP_LINK_EMAIL
function createConnection() {
  scpRequireAdmin_();
  const email = scpEmail_();
  const result = scpRequest_('post', '/connections', { externalId: email });
  PropertiesService.getScriptProperties().setProperty(scpKey_('pending', email), result.id);
  console.log('เปิดลิงก์นี้ด้วยบัญชี SCP Talk ของเจ้าของอีเมล ' + email + ' ภายใน 10 นาที:');
  console.log(result.connectUrl);
}

// เมื่อเจ้าของอีเมลกดยืนยันใน SCP Talk แล้ว ให้รันฟังก์ชันนี้จาก editor
function confirmConnection() {
  scpRequireAdmin_();
  const email = scpEmail_();
  const properties = PropertiesService.getScriptProperties();
  const key = scpKey_('pending', email);
  const id = properties.getProperty(key);
  if (!id) throw new Error('รัน createConnection สำหรับอีเมลนี้ก่อน');
  const state = scpRequest_('get', '/connections/' + encodeURIComponent(id));
  if (state.status !== 'connected' || !state.recipientId) {
    throw new Error('ยังเชื่อมไม่สำเร็จ (' + state.status + ') เปิดลิงก์และกดยืนยันก่อน ถ้าหมดอายุให้รัน createConnection ใหม่');
  }
  if (String(state.externalId).trim().toLowerCase() !== email) throw new Error('อีเมลของลิงก์ไม่ตรงกัน');
  properties.setProperty(scpKey_('recipient', email), state.recipientId);
  properties.deleteProperty(key);
  console.log('เชื่อมบัญชีเรียบร้อย: ' + email);
  retryPending();
}

// รันครั้งเดียวเพื่อติดตั้ง trigger ผูกกับฟอร์ม รันซ้ำไม่สร้าง trigger ซ้ำ
function installTriggers() {
  scpRequireAdmin_();
  scpConfig_();
  const form = FormApp.openById(SCP_FORM_ID);
  if (!form.collectsEmail()) throw new Error('เปิดรวบรวมอีเมลแบบ Verified ใน Google Forms ก่อน');
  // collectsEmail() ตรวจว่าเปิดรวบรวมอีเมลเท่านั้น เจ้าของต้องเลือก Verified เอง
  const triggers = ScriptApp.getProjectTriggers();
  if (!triggers.some(t => t.getHandlerFunction() === 'onFormSubmit' && t.getTriggerSourceId() === SCP_FORM_ID && t.getEventType() === ScriptApp.EventType.ON_FORM_SUBMIT)) {
    ScriptApp.newTrigger('onFormSubmit').forForm(form).onFormSubmit().create();
  }
  if (!triggers.some(t => t.getHandlerFunction() === 'retryPending' && t.getEventType() === ScriptApp.EventType.CLOCK)) {
    ScriptApp.newTrigger('retryPending').timeBased().everyMinutes(5).create();
  }
  console.log('ติดตั้งแล้ว: ' + form.getTitle());
  console.log('ลิงก์สำหรับทดลองส่งฟอร์ม: ' + form.getPublishedUrl());
}

// Trigger ของ Google Forms จะเรียกเอง อย่ากด Run ฟังก์ชันนี้โดยตรง
function onFormSubmit(e) {
  if (!e || !e.response || !e.source || e.source.getId() !== SCP_FORM_ID) {
    throw new Error('ฟังก์ชันนี้ต้องทำงานจาก Trigger เมื่อส่ง Google Form ที่กำหนด');
  }
  const answers = e.response.getItemResponses();
  const channel = answers.find(item => item.getItem().getTitle().trim() === SCP_CHANNEL_QUESTION);
  if (channel && String(channel.getResponse() || '').trim().toLowerCase() !== 'scp notify') {
    console.log('ข้ามคำตอบที่ไม่ได้เลือก Scp notify');
    return;
  }
  const email = String(e.response.getRespondentEmail() || '').trim().toLowerCase();
  if (!email) throw new Error('คำตอบนี้ไม่มีอีเมลผู้กรอก ตรวจการรวบรวมอีเมลแบบ Verified');
  const responseId = e.response.getId();
  if (!responseId) throw new Error('ไม่พบรหัสคำตอบ Google Forms');
  const eventId = 'form:' + scpHash_(SCP_FORM_ID + ':' + responseId);
  const answer = answers.find(item => item.getItem().getTitle().trim() === SCP_TEST_QUESTION);
  const message = answer ? String(answer.getResponse() || '').slice(0, 1000) : '';
  const nameAnswer = answers.find(item => item.getItem().getTitle().trim() === SCP_NAME_QUESTION);
  const displayName = nameAnswer ? String(nameAnswer.getResponse() || '').replace(/[\r\n]/g, ' ').trim().slice(0, 80) : '';
  const time = Utilities.formatDate(e.response.getTimestamp(), 'Asia/Bangkok', 'dd/MM/yyyy HH:mm');
  const job = {
    email: email,
    eventId: eventId,
    title: 'ส่งแบบฟอร์มสำเร็จ',
    // แต่ละสมาชิกใน array คือหนึ่งบรรทัด; '' คือเว้นบรรทัด; join('\n') ขึ้นบรรทัดจริง
    body: [
      'สวัสดีครับ คุณ' + (displayName || 'ผู้ใช้งาน'),
      'ได้รับคำตอบของคุณในฟอร์ม "' + e.source.getTitle() + '" แล้ว',
      'เวลา: ' + time,
      '',
      message ? 'รายละเอียด: ' + message : 'บันทึกข้อมูลเรียบร้อยแล้ว',
      'ขอบคุณครับ',
    ].join('\n'),
    url: e.source.getPublishedUrl(),
  };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const key = 'SCP_JOB_' + eventId.slice(5);
    // เก็บเนื้อหาเดิมระหว่างลองส่งซ้ำ เพื่อรักษา event ID และ payload ให้ตรงกัน
    if (!properties.getProperty(key)) properties.setProperty(key, JSON.stringify(job));
  } finally { lock.releaseLock(); }
  retryPending();
}

// เก็บงานที่ยังไม่เชื่อมหรือส่งไม่สำเร็จไว้ และลองส่งใหม่ทุก 5 นาที
function retryPending() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const properties = PropertiesService.getScriptProperties();
    const jobs = properties.getProperties();
    let sent = 0;
    for (const key of Object.keys(jobs).filter(key => key.indexOf('SCP_JOB_') === 0)) {
      if (sent >= 10) break;
      const job = JSON.parse(jobs[key]);
      const recipientKey = scpKey_('recipient', job.email);
      const recipient = properties.getProperty(recipientKey);
      if (!recipient) continue; // ไม่ส่งแทนไปยังเจ้าของฟอร์มหรือบัญชีอื่น
      try {
        scpRequest_('post', '/send', { recipientId: recipient, eventId: job.eventId, title: job.title, body: job.body, url: job.url });
        properties.deleteProperty(key);
        sent++;
      } catch (error) {
        if (error.status === 404) {
          properties.deleteProperty(recipientKey);
          console.log('ผู้รับยกเลิกหรือไม่มีสิทธิ์แล้ว ต้องเชื่อมอีเมลนี้ใหม่');
          continue;
        }
        console.log('เก็บข้อความรอส่ง: ' + error.message);
        break;
      }
    }
    console.log('ส่งเข้าระบบ SCP Talk แล้ว ' + sent + ' รายการ');
  } finally { lock.releaseLock(); }
}

// ใช้ตรวจด้วยตัวเองหลัง confirmConnection สำเร็จ โดยยังไม่ต้องส่งฟอร์ม
function testLinkedAccount() {
  scpRequireAdmin_();
  const email = scpEmail_();
  const recipient = PropertiesService.getScriptProperties().getProperty(scpKey_('recipient', email));
  if (!recipient) throw new Error('เชื่อมอีเมลนี้ด้วย createConnection และ confirmConnection ก่อน');
  const result = scpRequest_('post', '/send', {
    recipientId: recipient, eventId: 'manual-test:' + Utilities.getUuid(),
    title: 'ทดสอบ Google Forms', body: 'เชื่อม Google Forms กับบัญชี SCP Talk ของคุณสำเร็จแล้ว',
  });
  console.log('รับข้อความเข้าระบบแล้ว: ' + result.notificationId);
}

// เมื่อเปิดหน้า portal ในโปรเจกต์เดียวกัน: ป้องกันพนักงานเรียกฟังก์ชันตั้งค่าของแอดมินผ่าน google.script.run
// ไม่บังคับ Session สำหรับ trigger ส่งฟอร์ม/คิว เพราะ trigger ไม่ใช่การเข้าสู่ระบบพนักงาน
function scpRequireAdmin_() {
  const p = PropertiesService.getScriptProperties();
  if (p.getProperty('SCP_PORTAL_ENABLED') !== 'true' && typeof scpPortalBegin !== 'function') return;
  const email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  const admins = String(p.getProperty('SCP_ADMIN_EMAILS') || '').toLowerCase().split(',').map(s => s.trim());
  if (!email || !admins.includes(email)) throw new Error('ฟังก์ชันตั้งค่านี้สำหรับแอดมินเท่านั้น');
}

function scpConfig_() {
  const p = PropertiesService.getScriptProperties();
  const base = String(p.getProperty('SCP_NOTIFY_URL') || '').trim().replace(/\/+$/, '');
  const token = String(p.getProperty('SCP_NOTIFY_TOKEN') || '').trim();
  if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(base) || !/^scpn_[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('ตั้ง SCP_NOTIFY_URL เป็นโดเมน HTTPS และใส่ SCP_NOTIFY_TOKEN ใน Script Properties');
  }
  return { base: base, token: token };
}
function scpEmail_() {
  const email = String(PropertiesService.getScriptProperties().getProperty('SCP_LINK_EMAIL') || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('ใส่ SCP_LINK_EMAIL เป็นอีเมล Google ของผู้ที่จะเชื่อม');
  return email;
}
function scpHash_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    .map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join('');
}
function scpKey_(kind, email) { return 'SCP_' + kind.toUpperCase() + '_' + scpHash_(email.trim().toLowerCase()); }
function scpRequest_(method, path, data) {
  const cfg = scpConfig_();
  const options = { method: method, contentType: 'application/json', headers: { Authorization: 'Bearer ' + cfg.token }, muteHttpExceptions: true, followRedirects: false };
  if (data !== undefined) options.payload = JSON.stringify(data);
  const response = UrlFetchApp.fetch(cfg.base + '/api/v1/notify' + path, options);
  const status = response.getResponseCode();
  let body;
  try { body = JSON.parse(response.getContentText()); } catch (_) { throw new Error('ปลายทางไม่ตอบ JSON ตรวจที่อยู่ SCP Notify'); }
  if (status < 200 || status >= 300) {
    const error = new Error('SCP Notify HTTP ' + status + ': ' + (body.error ? body.error.message : 'ส่งคำขอไม่สำเร็จ'));
    error.status = status; throw error;
  }
  return body;
}
