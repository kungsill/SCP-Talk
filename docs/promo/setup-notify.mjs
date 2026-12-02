// DEMO only: a made-up website sends SCP Notify messages to the ER nurse, for the posts and video.
import { SCPNotify } from '../../tools/notify/client.mjs';
import { token, api, BASE } from './lib.mjs';

const boss = await token('director@scp.demo');
const er = await token('er@scp.demo');
const [org] = await api(boss, 'GET', '/api/v1/orgs');

async function site(name, origin) {
  const app = await api(boss, 'POST', '/api/v1/notify/apps', { orgId: org.id, name, origin });
  const notify = new SCPNotify(BASE, app.token);
  const c = await notify.connect('demo-er-001');
  const code = new URL(c.connectUrl, BASE).pathname.split('/').pop();
  await api(er, 'POST', '/api/v1/notify/consent/' + code, {});
  const s = await notify.status(c.id);
  return { notify, recipientId: s.recipientId };
}

const forms = await site('แบบฟอร์มขอใช้รถ (Google Forms)', 'https://forms.scp.demo');
await forms.notify.send({ recipientId: forms.recipientId, eventId: 'car:1', title: 'มีคำขอใช้รถใหม่', body: 'งาน ER ขอใช้รถพยาบาล พรุ่งนี้ 08:30 น.\nปลายทาง: โรงพยาบาลศูนย์\nโปรดตรวจและยืนยันในระบบ', url: 'https://forms.scp.demo/car/1' });
const ward = await site('ระบบตารางเวร', 'https://roster.scp.demo');
await ward.notify.send({ recipientId: ward.recipientId, eventId: 'roster:dec', title: 'ตารางเวรใหม่', body: 'สวัสดีค่ะ คุณกมลวรรณ\nประกาศตารางเวรเดือนธันวาคมแล้ว\nตรวจสอบเวรของคุณในระบบตารางเวร', url: 'https://roster.scp.demo/me' });
console.log('sent');
