// Turn on น้องชมพู in the DEMO only, point Typhoon at the local Ollama, and add made-up handbooks.
import { chromium, token, api, open, BASE } from './lib.mjs';
const t = await token('director@scp.demo');
const [org] = await api(t, 'GET', '/api/v1/orgs');
await api(t, 'POST', '/api/v1/assistant/enable', { orgId: org.id });
const providers = await api(t, 'GET', '/api/v1/assistant/providers?orgId=' + org.id);
console.log(providers.map(p => `${p.kind} ${p.name} ${p.baseUrl} ${p.model} ${p.enabled}`).join('\n'));
const ty = providers.find(p => p.kind === 'ollama');
for (const p of providers.filter(p => p.kind === 'router' && p.enabled)) await api(t, 'PUT', '/api/v1/assistant/providers/' + p.id, { orgId: org.id, kind: p.kind, name: p.name, baseUrl: p.baseUrl, model: p.model, keyEnv: p.keyEnv || '', maxLevel: p.maxLevel, roles: p.roles, priority: p.priority, dailyTokenLimit: p.dailyTokenLimit || 0, enabled: false, note: p.note || '' });
console.log(await api(t, 'POST', `/api/v1/assistant/providers/${ty.id}/test`, { orgId: org.id }).catch(e => e.message));

const b = await chromium.launch();
const h = await open(b, 'director', '/assistant/admin');
await h.getByRole('tab', { name: /คลังความรู้/ }).click();
const form = h.getByRole('form', { name: 'เพิ่มเอกสารคลังความรู้' });
const docs = [
  ['ระเบียบการลา', '2', 'ระเบียบการลา (ระบบสาธิต) การลาพักผ่อนประจำปี ให้ยื่นใบลาผ่านเมนูอนุมัติใน SCP Talk ล่วงหน้าไม่น้อยกว่า 3 วันทำการ หัวหน้างานอนุมัติขั้นแรก แล้วส่งต่อหัวหน้ากลุ่มงาน ลาป่วยเกิน 3 วันต้องแนบใบรับรองแพทย์ ลากิจต้องระบุเหตุผล'],
  ['คู่มือเครื่องพิมพ์', '1', 'คู่มือเครื่องพิมพ์ (ระบบสาธิต) หากกระดาษติด ให้ปิดเครื่อง เปิดฝาด้านหลังแล้วค่อยๆ ดึงกระดาษออกตามทิศทางที่กระดาษเดิน หากหมึกจาง ให้เปลี่ยนตลับหมึก แจ้งงานเทคโนโลยีสารสนเทศ โทร 500'],
  ['แนวทางเบิกค่าอบรม', '1', 'แนวทางเบิกค่าอบรม (ระบบสาธิต) ส่งคำขอเบิกผ่านเมนูอนุมัติ แบบฟอร์มขอเบิกเงิน แนบใบเสร็จและวุฒิบัตร ภายใน 30 วันหลังอบรม งานการเงินโอนเข้าบัญชีภายใน 7 วันทำการหลังอนุมัติ'],
];
for (const [title, ver, text] of docs) {
  await form.getByLabel('ไฟล์เอกสาร').setInputFiles({ name: title + '.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
  await form.getByLabel('ชื่อเอกสาร').fill(title);
  await form.getByLabel('ฉบับที่').fill(ver);
  await form.getByRole('button', { name: 'เพิ่มเข้าคลังความรู้' }).click();
  await h.getByRole('form', { name: 'เพิ่มเอกสารคลังความรู้' }).getByRole('status').filter({ hasText: title }).waitFor();
  console.log('added', title);
}
// The ER nurse joins the pilot group so the staff view can be shown too.
const members = await api(t, 'GET', `/api/v1/orgs/${org.id}/members`);
const er = members.find(m => (m.email || '').startsWith('er@') || m.displayName === 'กมลวรรณ แก้วใส');
if (er) await api(t, 'PUT', '/api/v1/assistant/access', { orgId: org.id, pilotOnly: true, userIds: [er.userId || er.id] }).then(() => console.log('pilot: er')).catch(e => console.log(e.message));
await b.close();
