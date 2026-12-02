// วางในโปรเจกต์เดียวกับ GoogleFormsExample.gs ถ้าจะใช้ร่วมกับฟอร์ม
// ไฟล์นี้ไม่ใช้ helper ของ Forms จึงใช้เป็น portal เดี่ยวได้ด้วย
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Connect').setTitle('เชื่อมบัญชี SCP Talk');
}

function scpPortalInfo() {
  const email = portalEmail_();
  return { email: email, connected: !!PropertiesService.getScriptProperties().getProperty(portalKey_('recipient', email)) };
}
function scpPortalBegin() {
  const email = portalEmail_(); // อ่านเจ้าของบัญชีจาก Google ไม่รับ email จากหน้า HTML
  const result = portalRequest_('post', '/connections', { externalId: email });
  PropertiesService.getScriptProperties().setProperty(portalKey_('pending', email), result.id);
  return { connectUrl: result.connectUrl };
}
function scpPortalConfirm() {
  const email = portalEmail_();
  const p = PropertiesService.getScriptProperties();
  const id = p.getProperty(portalKey_('pending', email));
  if (!id) throw new Error('กดสร้างลิงก์ของคุณก่อน');
  const result = portalRequest_('get', '/connections/' + encodeURIComponent(id));
  if (result.status !== 'connected' || result.externalId !== email || !result.recipientId) throw new Error('ยังไม่ยืนยัน หรือหมดอายุ กรุณาตรวจลิงก์ของคุณ');
  // ใช้คีย์แบบเดียวกับ Forms: เมื่อเชื่อมสำเร็จ trigger ของฟอร์มอ่านผู้รับได้
  p.setProperty(portalKey_('recipient', email), result.recipientId);
  p.deleteProperty(portalKey_('pending', email));
  return { connected: true }; // เจ้าของ trigger จะลองส่งคิวที่รอในรอบถัดไป
}

function portalEmail_() {
  // Deploy แบบ Execute as: User accessing the web app
  const email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Google ไม่ส่งอีเมลที่ยืนยันแล้ว กรุณาตรวจการ Deploy/บัญชี ไม่ใช้ช่องกรอกอีเมลแทน');
  const p = PropertiesService.getScriptProperties();
  if (p.getProperty('SCP_PORTAL_ENABLED') !== 'true' || !String(p.getProperty('SCP_ADMIN_EMAILS') || '').trim()) throw new Error('แอดมินต้องตั้ง SCP_PORTAL_ENABLED=true และ SCP_ADMIN_EMAILS ก่อนเปิดหน้าเชื่อม');
  // แอดมินต้องกำหนดอีเมลที่อนุญาตก่อนเปิดใช้ คั่นด้วย comma
  const allowed = String(p.getProperty('SCP_ALLOWED_EMAILS') || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (!allowed.includes(email)) throw new Error('บัญชีนี้ยังไม่ได้รับอนุญาต กรุณาติดต่อแอดมิน');
  return email;
}
function portalKey_(kind, email) {
  const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email, Utilities.Charset.UTF_8)
    .map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join('');
  return 'SCP_' + kind.toUpperCase() + '_' + hash;
}
function portalRequest_(method, path, data) {
  const p = PropertiesService.getScriptProperties();
  const base = String(p.getProperty('SCP_NOTIFY_URL') || '').trim().replace(/\/+$/, '');
  const token = String(p.getProperty('SCP_NOTIFY_TOKEN') || '').trim();
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(base) || !/^scpn_[A-Za-z0-9_-]+$/.test(token)) throw new Error('แอดมินยังไม่ได้ตั้ง SCP Notify');
  const options = { method: method, contentType: 'application/json', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true, followRedirects: false };
  if (data !== undefined) options.payload = JSON.stringify(data);
  const response = UrlFetchApp.fetch(base + '/api/v1/notify' + path, options);
  const status = response.getResponseCode();
  if (status < 200 || status >= 300) {
    const error = new Error('SCP Notify HTTP ' + status + ' กรุณาตรวจการตั้งค่า/ลิงก์');
    error.status = status; throw error;
  }
  return JSON.parse(response.getContentText());
}
