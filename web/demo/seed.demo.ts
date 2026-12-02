import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test';

// Made-up staff and activity for showing SCP Talk to management and IT.
// Every name, number and message here is invented; no real staff data.
// Times are relative to when the seed runs, so run it shortly before a demo.

const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo.1234';
const DOMAIN = 'scp.demo';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

interface Person {
  key: string;
  name: string;
  title: string;
  dept: string;
  phone?: string;
  role?: 'admin';
}

const DEPTS: { name: string; parent?: string }[] = [
  { name: 'บริหารทั่วไป' },
  { name: 'องค์กรแพทย์' },
  { name: 'การพยาบาล' },
  { name: 'อุบัติเหตุและฉุกเฉิน (ER)', parent: 'การพยาบาล' },
  { name: 'ผู้ป่วยใน', parent: 'การพยาบาล' },
  { name: 'ผู้ป่วยนอก', parent: 'การพยาบาล' },
  { name: 'เภสัชกรรม' },
  { name: 'เทคนิคการแพทย์' },
  { name: 'ทันตกรรม' },
  { name: 'เทคโนโลยีสารสนเทศ' },
  { name: 'การเงินและบัญชี' },
];

// The first person creates the organization (owner).
const PEOPLE: Person[] = [
  { key: 'director', name: 'นพ.วิทยา ใจดี', title: 'ผู้อำนวยการโรงพยาบาล', dept: 'บริหารทั่วไป', phone: '100' },
  { key: 'headnurse', name: 'สุภาพร ศรีสุข', title: 'หัวหน้าพยาบาล', dept: 'การพยาบาล', phone: '200', role: 'admin' },
  { key: 'er', name: 'กมลวรรณ แก้วใส', title: 'พยาบาลวิชาชีพ', dept: 'อุบัติเหตุและฉุกเฉิน (ER)', phone: '211' },
  { key: 'er2', name: 'ณัฐพล บุญมา', title: 'พยาบาลวิชาชีพ', dept: 'อุบัติเหตุและฉุกเฉิน (ER)' },
  { key: 'er3', name: 'ศิริพร คำดี', title: 'ผู้ช่วยพยาบาล', dept: 'อุบัติเหตุและฉุกเฉิน (ER)' },
  { key: 'ipd', name: 'จันทร์เพ็ญ สายสุข', title: 'หัวหน้าตึกผู้ป่วยใน', dept: 'ผู้ป่วยใน', phone: '221' },
  { key: 'ipd2', name: 'วรรณา พรหมมา', title: 'พยาบาลวิชาชีพ', dept: 'ผู้ป่วยใน' },
  { key: 'opd', name: 'พิมพ์ชนก ทองคำ', title: 'พยาบาลวิชาชีพ', dept: 'ผู้ป่วยนอก', phone: '231' },
  { key: 'doctor', name: 'นพ.ภาณุ วงศ์ใหญ่', title: 'แพทย์เวชปฏิบัติทั่วไป', dept: 'องค์กรแพทย์' },
  { key: 'doctor2', name: 'พญ.ชุติมา แสงจันทร์', title: 'แพทย์เวชศาสตร์ครอบครัว', dept: 'องค์กรแพทย์' },
  { key: 'pharmacy', name: 'ภก.ธนพล มั่นคง', title: 'หัวหน้ากลุ่มงานเภสัชกรรม', dept: 'เภสัชกรรม', phone: '300' },
  { key: 'pharmacy2', name: 'ภญ.อรอุมา จันทร์หอม', title: 'เภสัชกร', dept: 'เภสัชกรรม' },
  { key: 'lab', name: 'ประเสริฐ ดวงดี', title: 'นักเทคนิคการแพทย์', dept: 'เทคนิคการแพทย์', phone: '400' },
  { key: 'dent', name: 'ทพญ.มณีรัตน์ ใจงาม', title: 'ทันตแพทย์', dept: 'ทันตกรรม' },
  { key: 'it', name: 'ปิยะ รักงาน', title: 'นักวิชาการคอมพิวเตอร์', dept: 'เทคโนโลยีสารสนเทศ', phone: '500', role: 'admin' },
  { key: 'finance', name: 'อรุณี ทองดี', title: 'หัวหน้างานการเงิน', dept: 'การเงินและบัญชี', phone: '600' },
  { key: 'finance2', name: 'สมชาย เพชรรัตน์', title: 'เจ้าหน้าที่การเงิน', dept: 'การเงินและบัญชี' },
  { key: 'clerk', name: 'ลำดวน แสงทอง', title: 'เจ้าพนักงานธุรการ', dept: 'บริหารทั่วไป', phone: '101' },
];

type Who = { id: string; token: string; email: string };

async function ok(r: Promise<APIResponse>, what: string) {
  const res = await r;
  expect(res.ok(), `${what}: ${res.status()} ${await res.text()}`).toBe(true);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** Today (or `days` from today) at hh:mm local time. */
const at = (days: number, hh: number, mm = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hh, mm, 0, 0);
  return d.getTime();
};

test('seed the demo hospital', async ({ request, browser }) => {
  const api = (u: Who) => ({
    get: (path: string) => ok(request.get(path, { headers: { Authorization: 'Bearer ' + u.token } }), 'GET ' + path),
    post: (path: string, data?: unknown) => ok(request.post(path, { headers: { Authorization: 'Bearer ' + u.token }, data }), 'POST ' + path),
    put: (path: string, data: unknown) => ok(request.put(path, { headers: { Authorization: 'Bearer ' + u.token }, data }), 'PUT ' + path),
    patch: (path: string, data: unknown) => ok(request.patch(path, { headers: { Authorization: 'Bearer ' + u.token }, data }), 'PATCH ' + path),
  });

  // ---- people and organization ----
  const u: Record<string, Who> = {};
  // Made-up accounts accept the current terms up front, so the consent dialog doesn't cover the demo.
  const { termsVersion } = await ok(request.get('/api/v1/server-info'), 'server-info');
  for (const p of PEOPLE) {
    const email = `${p.key}@${DOMAIN}`;
    const b = await ok(request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: p.name, platform: 'web' } }), 'register ' + p.key);
    u[p.key] = { id: b.user.id, token: b.accessToken, email };
    await api(u[p.key]).patch('/api/v1/me', { title: p.title, ...(p.phone ? { phone: p.phone } : {}) });
    if (termsVersion) await api(u[p.key]).post('/api/v1/me/terms', { version: termsVersion });
  }
  const boss = api(u.director);
  const org = await boss.post('/api/v1/orgs', { name: 'โรงพยาบาลสีชมพู (ระบบสาธิต)' });
  for (const p of PEOPLE.slice(1)) await api(u[p.key]).post('/api/v1/orgs/join', { inviteCode: org.inviteCode });
  const o = `/api/v1/orgs/${org.id}`;

  const dept: Record<string, string> = {};
  for (const [i, d] of DEPTS.entries()) {
    const made = await boss.post(o + '/departments', { name: d.name, sortOrder: i, ...(d.parent ? { parentId: dept[d.parent] } : {}) });
    dept[d.name] = made.id;
  }
  for (const p of PEOPLE) {
    await boss.patch(`${o}/members/${u[p.key].id}`, { title: p.title, departmentId: dept[p.dept], ...(p.role ? { role: p.role } : {}) });
  }

  // ---- chats ----
  const say = (who: string, conv: string, body: string, extra: Record<string, unknown> = {}) =>
    api(u[who]).post(`/api/v1/conversations/${conv}/messages`, { clientMsgId: crypto.randomUUID(), body, ...extra });
  const group = async (owner: string, name: string, members: string[]) =>
    (await api(u[owner]).post('/api/v1/conversations/group', { orgId: org.id, name, memberIds: members.map((k) => u[k].id) })).id as string;
  const direct = async (a: string, b: string) => (await api(u[a]).post('/api/v1/conversations/direct', { userId: u[b].id })).id as string;

  const it = await group('it', 'ทีม IT และงานระบบ', ['director', 'clerk']);
  await say('it', it, 'อัปเดตครับ ระบบ SCP Talk ติดตั้งบนเครื่องทดลองเรียบร้อย พร้อมให้ทุกหน่วยงานทดสอบ');
  await say('clerk', it, 'เครื่องพิมพ์ห้องธุรการขึ้น paper jam บ่อยค่ะ ฝากดูให้ด้วยนะคะ');
  await say('it', it, 'รับทราบครับ เดี๋ยวบ่ายนี้เข้าไปดูให้ครับ');

  const er = await group('headnurse', 'ER อุบัติเหตุฉุกเฉิน', ['er', 'er2', 'er3', 'doctor']);
  await say('er', er, 'เวรเช้าวันนี้ผู้ป่วยรอตรวจ 12 ราย เตียงสังเกตอาการว่าง 2 เตียงค่ะ');
  await say('doctor', er, 'รับทราบครับ เดี๋ยวผมลงไปช่วยตรวจหลัง round ward');
  await say('er2', er, 'รถ refer ไปโรงพยาบาลศูนย์ออกเวลา 10:30 น. ผู้ป่วยอาการคงที่ครับ');
  await say('headnurse', er, '@กมลวรรณ แก้วใส ช่วยสรุปรายงานอุบัติการณ์เมื่อวานส่งภายในวันนี้ด้วยนะคะ', { mentions: [u.er.id] });
  await say('er', er, 'ได้ค่ะหัวหน้า จะส่งก่อน 4 โมงเย็นค่ะ');
  await say('er3', er, 'ชุดทำแผลในรถฉุกเฉินเติมครบแล้วค่ะ');

  const board = await group('director', 'ผู้บริหาร รพ.สีชมพู', ['headnurse', 'pharmacy', 'finance', 'it', 'doctor']);
  await say('director', board, 'สวัสดีครับทุกท่าน ต่อไปเราจะใช้ SCP Talk เป็นช่องทางหลักในการสื่อสารภายใน ข้อมูลเก็บบนเซิร์ฟเวอร์ของโรงพยาบาลเองครับ');
  await say('headnurse', board, 'รับทราบค่ะ ผอ. ฝ่ายการพยาบาลจะแจ้งน้องๆ ทุกตึกให้เริ่มใช้ภายในสัปดาห์นี้ค่ะ');
  await say('finance', board, 'แผนจัดซื้อครุภัณฑ์ไตรมาสแรกส่งเข้าระบบอนุมัติแล้วนะคะ รบกวน ผอ. พิจารณาค่ะ');
  await say('it', board, 'ระบบใช้ได้ทั้งคอมพิวเตอร์ มือถือ Android และ iPhone ครับ ใครติดปัญหาทักผมได้เลย');
  await say('pharmacy', board, 'เยี่ยมครับ ต่อไปแจ้งเรื่องยาขาดคลังผ่านที่นี่ได้เลย');
  await say('director', board, 'พรุ่งนี้ 9 โมงประชุมกรรมการบริหาร ห้องประชุม 1 ขอทุกท่านเข้าร่วมพร้อมกันนะครับ', { ding: true });

  const erPharm = await direct('er', 'pharmacy');
  await say('er', erPharm, 'ภก.ธนพล คะ Adrenaline ใน ER เหลือ 5 amp ขอเบิกเพิ่มด่วนได้ไหมคะ');
  await say('pharmacy', erPharm, 'ได้ครับ เดี๋ยวให้น้องนำส่งภายใน 30 นาทีครับ');
  const bossNurse = await direct('director', 'headnurse');
  await say('headnurse', bossNurse, 'ผอ.คะ รายงานอัตรากำลังพยาบาลเดือนนี้จะส่งให้ภายในวันพฤหัสค่ะ');
  await say('director', bossNurse, 'ขอบคุณครับ ไม่ต้องรีบ ขอให้ครบถ้วนก็พอครับ');

  // ---- announcements ----
  const welcome = await boss.post(o + '/announcements', {
    title: 'ยินดีต้อนรับสู่ SCP Talk',
    body: 'ระบบสื่อสารภายในของโรงพยาบาลสีชมพู ใช้แชต ประกาศ งาน อนุมัติ ลงเวลา และเอกสารได้ในที่เดียว ข้อมูลเก็บบนเซิร์ฟเวอร์ของโรงพยาบาลเอง\n\nกรุณากด "รับทราบ" เพื่อยืนยันว่าได้อ่านแล้ว',
    requireAck: true,
    pinned: true,
  });
  const drill = await boss.post(o + '/announcements', {
    title: 'ซ้อมแผนอัคคีภัยประจำปี',
    body: 'วันศุกร์ที่จะถึงนี้ เวลา 14:00 น. ขอให้ทุกหน่วยงานเตรียมความพร้อม และตรวจสอบถังดับเพลิงในพื้นที่ของตนเอง',
  });
  await boss.post(o + '/announcements', {
    title: 'ตารางเวรพยาบาลเดือนหน้า',
    body: 'ตารางเวรเดือนหน้าอยู่ในไฟล์องค์กร โฟลเดอร์ "แบบฟอร์มและตาราง" หากต้องการแลกเวรแจ้งหัวหน้าตึกภายในวันที่ 25',
    departmentIds: [dept['การพยาบาล']],
  });

  // Most staff have acknowledged the welcome notice; some have read the drill notice.
  for (const k of ['headnurse', 'er', 'er2', 'er3', 'ipd', 'ipd2', 'opd', 'pharmacy', 'pharmacy2', 'lab', 'it', 'finance', 'clerk']) {
    await api(u[k]).post(`/api/v1/announcements/${welcome.id}/ack`);
  }
  for (const k of ['headnurse', 'er', 'ipd', 'pharmacy', 'it', 'clerk']) await api(u[k]).post(`/api/v1/announcements/${drill.id}/read`);

  // ---- tasks ----
  const task = (who: string, title: string, assignee: string, dueAt: number | null, priority: string, description = '') =>
    api(u[who]).post('/api/v1/tasks', { orgId: org.id, title, description, assigneeId: u[assignee].id, dueAt, priority });
  await task('director', 'ตรวจระบบไฟสำรอง (UPS) ห้องเซิร์ฟเวอร์', 'it', at(1, 12), 'high', 'ทดสอบสำรองไฟอย่างน้อย 15 นาที และบันทึกผล');
  await task('director', 'สรุปอัตรากำลังพยาบาลเดือนนี้', 'headnurse', at(3, 16), 'normal');
  await task('headnurse', 'สรุปรายงานอุบัติการณ์ ER เมื่อวาน', 'er', at(0, 16), 'urgent');
  await task('pharmacy', 'ตรวจนับยาเสพติดประจำเดือน', 'pharmacy2', at(2, 15), 'normal');
  const done = await task('finance', 'ปิดงบรายจ่ายประจำเดือน', 'finance2', at(-1, 16), 'normal');
  await api(u.finance2).patch('/api/v1/tasks/' + done.id, { status: 'done' });
  const doing = await task('director', 'จัดทำแผนจัดซื้อครุภัณฑ์ปี 2570', 'finance', at(5, 16), 'high');
  await api(u.finance).patch('/api/v1/tasks/' + doing.id, { status: 'doing' });

  // ---- approvals (the organization's default forms) ----
  const templates: { id: string; name: string }[] = await boss.get(o + '/approval-templates');
  const tpl = (name: string) => templates.find((t) => t.name === name)!.id;
  const step = (name: string, who: string) => ({ name, mode: 'any', approverIds: [u[who].id] });
  const leave = await api(u.er).post('/api/v1/approvals', {
    templateId: tpl('ขอลา'),
    form: { leaveType: 'ลาพักร้อน', from: ymd(at(14, 8)), to: ymd(at(16, 8)), reason: 'พาครอบครัวไปเที่ยวต่างจังหวัด ได้แลกเวรกับคุณณัฐพลเรียบร้อยแล้ว' },
    steps: [step('หัวหน้าพยาบาล', 'headnurse'), step('ผู้อำนวยการ', 'director')],
  });
  await api(u.headnurse).post(`/api/v1/approvals/${leave.id}/decision`, { decision: 'approve', comment: 'อนุญาต แลกเวรเรียบร้อยแล้ว' });
  await api(u.finance).post('/api/v1/approvals', {
    templateId: tpl('ขอซื้อ'),
    form: { item: 'เครื่องวัดความดันโลหิตอัตโนมัติ', quantity: '5', budget: '25000', reason: 'ทดแทนเครื่องเดิมที่ชำรุดในตึกผู้ป่วยใน' },
    steps: [step('ผู้อำนวยการ', 'director')],
  });
  const claim = await api(u.it).post('/api/v1/approvals', {
    templateId: tpl('เบิกเงิน'),
    form: { item: 'สาย LAN และหัวต่อ RJ45', amount: '1850', date: ymd(Date.now()), detail: 'ใช้เดินสายจุดลงเวลาหน้าห้องฉุกเฉิน' },
    steps: [step('การเงิน', 'finance')],
  });
  await api(u.finance).post(`/api/v1/approvals/${claim.id}/decision`, { decision: 'approve', comment: 'โอนเข้าบัญชีภายในวันศุกร์' });
  await api(u.opd).post('/api/v1/approvals', {
    templateId: tpl('ขอลา'),
    form: { leaveType: 'ลาป่วย', from: ymd(Date.now()), to: ymd(Date.now()), reason: 'มีไข้ ไปพบแพทย์' },
    steps: [step('หัวหน้าพยาบาล', 'headnurse')],
  });

  // ---- attendance: most people have clocked in; the director has not (try it live) ----
  for (const k of ['headnurse', 'er', 'er2', 'ipd', 'opd', 'pharmacy', 'pharmacy2', 'lab', 'it', 'finance', 'clerk']) {
    await api(u[k]).post(o + '/attendance/clock', { kind: 'in' });
  }

  // ---- forms ----
  const { form: survey } = await boss.post('/api/v1/forms', {
    orgId: org.id,
    title: 'สำรวจความพึงพอใจการใช้ SCP Talk',
    description: 'ใช้เวลาไม่ถึง 1 นาที คำตอบช่วยให้เราปรับปรุงระบบ',
    fields: [
      { key: 'unit', label: 'หน่วยงานของคุณ', type: 'text', required: true },
      { key: 'score', label: 'ความพึงพอใจโดยรวม', type: 'select', required: true, options: ['มากที่สุด', 'มาก', 'ปานกลาง', 'น้อย'] },
      { key: 'idea', label: 'ข้อเสนอแนะ', type: 'textarea' },
    ],
    status: 'open',
    audience: 'org',
    allowMultiple: false,
    members: [],
  });
  const answers: [string, string, string, string][] = [
    ['headnurse', 'การพยาบาล', 'มากที่สุด', 'อยากให้มีแจ้งเตือนตารางเวร'],
    ['er', 'ER', 'มาก', 'ใช้ส่งข้อมูลระหว่างเวรสะดวกขึ้นมาก'],
    ['er2', 'ER', 'มากที่สุด', ''],
    ['pharmacy', 'เภสัชกรรม', 'มาก', 'อยากให้เชื่อมกับระบบคลังยา'],
    ['lab', 'เทคนิคการแพทย์', 'ปานกลาง', 'ยังไม่ค่อยคุ้น ขออบรมเพิ่ม'],
    ['finance', 'การเงิน', 'มาก', 'ระบบอนุมัติช่วยลดกระดาษได้มาก'],
    ['clerk', 'ธุรการ', 'มากที่สุด', ''],
  ];
  for (const [who, unit, score, idea] of answers) {
    await api(u[who]).post(`/api/v1/forms/${survey.id}/responses`, { clientId: crypto.randomUUID(), answers: { unit, score, idea } });
  }
  await boss.post('/api/v1/forms', {
    orgId: org.id,
    title: 'แจ้งความประสงค์ฉีดวัคซีนไข้หวัดใหญ่',
    description: 'สำหรับบุคลากรทุกคน ภายในสิ้นเดือนนี้',
    fields: [
      { key: 'want', label: 'ต้องการฉีดวัคซีน', type: 'select', required: true, options: ['ต้องการ', 'ไม่ต้องการ'] },
      { key: 'day', label: 'วันที่สะดวก', type: 'date' },
    ],
    status: 'open',
    audience: 'org',
    allowMultiple: false,
    members: [],
  });

  // ---- files ----
  const folder = async (name: string) => (await boss.post(o + '/drive/folders', { name })).id as string;
  const rules = await folder('ระเบียบและคำสั่ง');
  const forms = await folder('แบบฟอร์มและตาราง');
  const upload = (folderId: string, name: string, mimeType: string, text: string) =>
    ok(
      request.post(`/api/v1/files?orgId=${org.id}&folderId=${folderId}`, {
        headers: { Authorization: 'Bearer ' + u.director.token },
        multipart: { file: { name, mimeType, buffer: Buffer.from('﻿' + text, 'utf8') } },
      }),
      'upload ' + name,
    );
  await upload(
    forms,
    'ตารางเวรพยาบาล-ตัวอย่าง.csv',
    'text/csv',
    'วันที่,เวรเช้า,เวรบ่าย,เวรดึก\n1,กมลวรรณ,ณัฐพล,ศิริพร\n2,ณัฐพล,ศิริพร,กมลวรรณ\n3,ศิริพร,กมลวรรณ,ณัฐพล\n',
  );
  await upload(forms, 'เบอร์โทรภายใน.txt', 'text/plain', PEOPLE.filter((p) => p.phone).map((p) => `${p.phone}\t${p.name}\t${p.title}`).join('\n') + '\n');
  // Office files to open with "แก้ไขออนไลน์" (SCP Office in the browser), made with the SCP Office CLIs.
  const office = (folderId: string, name: string, fixture: string, mimeType: string) =>
    ok(
      request.post(`/api/v1/files?orgId=${org.id}&folderId=${folderId}`, {
        headers: { Authorization: 'Bearer ' + u.director.token },
        multipart: { file: { name, mimeType, buffer: readFileSync(fixture) } },
      }),
      'upload ' + name,
    );
  await office(forms, 'บันทึกข้อความ (แม่แบบ).docx', 'e2e/fixtures/memo.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  await office(forms, 'ขออนุมัติจัดซื้อวัสดุ.xlsx', 'e2e/fixtures/budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  await office(forms, 'แผนงานไตรมาส 1.pptx', 'e2e/fixtures/plan.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  await office(rules, 'บันทึกข้อความ (ตัวอย่าง PDF).pdf', 'e2e/fixtures/memo.pdf', 'application/pdf');
  await upload(rules, 'แนวปฏิบัติการใช้ระบบสื่อสารภายใน.txt', 'text/plain', '1. ใช้ SCP Talk สำหรับงานของโรงพยาบาลเท่านั้น\n2. ห้ามส่งข้อมูลผู้ป่วยที่ระบุตัวตนได้ในกลุ่มที่มีผู้ไม่เกี่ยวข้อง\n3. เรื่องด่วนใช้ปุ่ม DING หรือโทรผ่านแอป\n');

  // ---- documents and knowledge base (content is typed in the editor) ----
  const space = await boss.post('/api/v1/wiki/spaces', { orgId: org.id, name: 'คู่มือปฏิบัติงาน', description: 'ขั้นตอนและแนวทางที่ทุกหน่วยงานใช้ร่วมกัน', icon: '📘', visibility: 'org_edit' });
  const page = async (title: string, extra: Record<string, unknown>) => (await boss.post('/api/v1/docs', { orgId: org.id, title, ...extra })).doc.id as string;
  const docs: [string, string[]][] = [
    [
      await page('ขั้นตอนรับผู้ป่วยฉุกเฉิน (Triage)', { spaceId: space.space.id }),
      ['## จุดประสงค์', 'คัดแยกผู้ป่วยตามความรุนแรงให้ได้รับการรักษาทันเวลา', '## ขั้นตอน', '1. ประเมินสัญญาณชีพภายใน 5 นาทีหลังมาถึง', 'จัดระดับความรุนแรงตามเกณฑ์ 5 ระดับ', 'แจ้งแพทย์เวรทันทีเมื่อเป็นระดับ 1-2'],
    ],
    [
      await page('แนวทางป้องกันการติดเชื้อในโรงพยาบาล', { spaceId: space.space.id }),
      ['## หลักปฏิบัติ', '- ล้างมือ 7 ขั้นตอนก่อนและหลังสัมผัสผู้ป่วย', 'สวมอุปกรณ์ป้องกันตามระดับความเสี่ยง', 'แยกขยะติดเชื้อในถุงแดงทุกครั้ง'],
    ],
    [
      await page('แผนพัฒนาคุณภาพ ปี 2570', { visibility: 'org_edit' }),
      ['## เป้าหมาย', '- ลดระยะเวลารอตรวจ OPD เหลือไม่เกิน 60 นาที', 'ลดการใช้กระดาษในงานอนุมัติลง 50%', 'บุคลากรใช้ระบบสื่อสารภายในครบ 100%'],
    ],
  ];
  const ctx = await browser.newContext();
  const tab = await ctx.newPage();
  await tab.goto('/login');
  await tab.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(u.director.email);
  await tab.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await tab.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await tab.waitForURL((url) => !url.pathname.startsWith('/login'));
  for (const [id, lines] of docs) {
    await tab.goto('/docs/' + id);
    const body = tab.getByRole('textbox', { name: 'เนื้อหาเอกสาร', exact: true });
    await body.click();
    // Markdown shortcuts (## , - , 1. ) become headings and lists; lines after a
    // list item continue the list, and an Enter on the empty item ends it.
    let inList = false;
    for (const [i, line] of lines.entries()) {
      if (i > 0) await tab.keyboard.press('Enter');
      if (line.startsWith('## ') && inList) {
        await tab.keyboard.press('Enter');
        inList = false;
      }
      if (/^(- |\d+\. )/.test(line)) inList = true;
      await tab.keyboard.type(line);
    }
    await expect(tab.locator('.doc-status')).toHaveText('บันทึกแล้ว', { timeout: 20_000 });
  }
  await ctx.close();

  // ---- meetings ----
  const meet = (who: string, title: string, startAt: number, endAt: number, people: string[], location = '', description = '') =>
    api(u[who]).post('/api/v1/meetings', { orgId: org.id, title, startAt, endAt, location, description, participantIds: people.map((k) => u[k].id) });
  // Open now and for the next three hours, so the "join now" card shows during the demo.
  await meet('headnurse', 'ประชุมด่วน: เตรียมรับผู้ป่วยอุบัติเหตุหมู่', Date.now() - 5 * MIN, Date.now() + 3 * HOUR, ['director', 'er', 'er2', 'doctor'], '', 'ซ้อมแผนรับอุบัติเหตุหมู่ช่วงเทศกาล');
  const exec = await meet('director', 'ประชุมกรรมการบริหารประจำเดือน', at(1, 9), at(1, 11), ['headnurse', 'pharmacy', 'finance', 'it', 'doctor'], 'ห้องประชุม 1 ชั้น 2', 'วาระ: งบประมาณไตรมาส 1, ผลการใช้ระบบสื่อสารภายใน');
  for (const k of ['headnurse', 'pharmacy', 'it']) await api(u[k]).post(`/api/v1/meetings/${exec.id}/respond`, { response: 'accepted' });
  await api(u.finance).post(`/api/v1/meetings/${exec.id}/respond`, { response: 'tentative' });
  const review = await meet('headnurse', 'ทบทวนอุบัติการณ์ความเสี่ยง ER', at(2, 13, 30), at(2, 14, 30), ['er', 'er2', 'er3', 'doctor', 'director'], 'ห้องประชุม ER');
  await api(u.er).post(`/api/v1/meetings/${review.id}/respond`, { response: 'accepted' });

  console.log(`Seeded ${PEOPLE.length} people in "${org.name}". Sign in with <key>@${DOMAIN} / ${PASSWORD}`);
});
