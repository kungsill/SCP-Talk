import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// Screenshots for the user manual (docs/manual). Not a test: runs only with
// MANUAL_OUT=<folder>, against a test server that asks for consent (terms on)
// whose database is .local/e2e/load-data/load.db. Sample people only.
const OUT = process.env.MANUAL_OUT ?? '';
const E2E = path.resolve(process.cwd(), '..', '.local', 'e2e');
const PW = 'Passw0rd!web';
const TEMP = 'Scp.10999';
const OFFICE = { latitude: 16.4396, longitude: 102.8287 };
const AWAY = { latitude: 16.4705, longitude: 102.8591 };
const PHONE = { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESK = { viewport: { width: 1366, height: 820 } };
const ICON = readFileSync(path.resolve(process.cwd(), 'public', 'icon-512.png'));
const LOGO = readFileSync(path.resolve(process.cwd(), 'public', 'icon-192.png'));

test.skip(!OUT, 'manual screenshots only (set MANUAL_OUT)');
test.setTimeout(10 * 60_000);

async function shot(p: Page, name: string, full = false) {
  await p.waitForTimeout(450); // animations settle
  await p.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 86, fullPage: full });
}

function nationalId(): string {
  let d = '1';
  for (let i = 0; i < 11; i++) d += Math.floor(Math.random() * 10);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (13 - i);
  return d + ((11 - (sum % 11)) % 10);
}

test('manual screenshots', async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/server-info')).json();
  const tag = Date.now().toString(36);
  const reg = async (name: string, slug: string) => {
    const email = `${slug}-${tag}@manual.local`;
    const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PW, displayName: name, platform: 'web' } })).json();
    const auth = { Authorization: 'Bearer ' + b.accessToken };
    if (info.termsVersion) await request.post('/api/v1/me/terms', { headers: auth, data: { version: info.termsVersion } });
    return { email, id: b.user.id as string, auth };
  };
  const hrd = await reg('งาน HRD', 'hrd');
  const a = await reg('สมศรี ใจดี', 'somsri');
  const b = await reg('วิชัย รักงาน', 'wichai');
  const org = await (await request.post('/api/v1/orgs', { headers: hrd.auth, data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  for (const u of [a, b]) await request.post('/api/v1/orgs/join', { headers: u.auth, data: { inviteCode: org.inviteCode } });
  const dept = async (name: string) => (await (await request.post(`/api/v1/orgs/${org.id}/departments`, { headers: hrd.auth, data: { name } })).json()).id as string;
  const opd = await dept('งานการพยาบาลผู้ป่วยนอก');
  await dept('งานสุขภาพดิจิทัล');
  await dept('กลุ่มงานเภสัชกรรม');
  for (const [u, d, bo] of [
    [a, opd, '104'],
    [b, opd, '123'],
  ] as const)
    await request.patch(`/api/v1/orgs/${org.id}/members/${u.id}`, { headers: hrd.auth, data: { departmentId: d, title: 'พยาบาลวิชาชีพ', backofficeId: bo } });

  // A staff member from the HR file: national ID + temporary password.
  const nid = nationalId();
  execFileSync(path.join(E2E, 'scptalk-server.exe'), ['-env', 'none.env', 'import-staff', org.id], {
    cwd: E2E,
    input: JSON.stringify([{ nationalId: nid, prefix: 'น.ส.', firstName: 'พรทิพย์', lastName: 'ตัวอย่าง', position: 'พยาบาลวิชาชีพ', division: 'กลุ่มงานการพยาบาล', unit: 'งานการพยาบาลผู้ป่วยนอก' }]),
    env: {
      ...process.env,
      SCP_DB_DRIVER: 'sqlite',
      SCP_DATABASE_URL: 'load-data/load.db',
      SCP_STORAGE_DIR: 'load-data/files',
      SCP_JWT_SECRET: 'load-secret-load-secret-load-secret-0123456789',
      SCP_STAFF_INITIAL_PASSWORD: TEMP,
    },
  });
  const members = await (await request.get(`/api/v1/orgs/${org.id}/members`, { headers: hrd.auth })).json();
  const d = (members as { userId: string; displayName: string }[]).find((m) => m.displayName.includes('พรทิพย์'))!;

  // Chats with something in them.
  const conv = await (await request.post('/api/v1/conversations/group', { headers: hrd.auth, data: { orgId: org.id, name: 'งานการพยาบาลผู้ป่วยนอก', memberIds: [a.id, b.id, d.userId] } })).json();
  let n = 0;
  const say = (u: { auth: object }, body: string) => request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: u.auth as Record<string, string>, data: { type: 'text', body, clientMsgId: tag + ++n } });
  const sendFile = async (u: { auth: object }, name: string, mimeType: string, buffer: Buffer, type = 'file') => {
    const f = await (await request.post(`/api/v1/files?conversationId=${conv.id}`, { headers: u.auth as Record<string, string>, multipart: { file: { name, mimeType, buffer } } })).json();
    return request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: u.auth as Record<string, string>, data: { type, fileId: f.id, clientMsgId: tag + ++n } });
  };
  await say(a, 'สวัสดีค่ะ พรุ่งนี้ประชุมทีม 9 โมง ห้องประชุม 2 นะคะ');
  await say(b, 'รับทราบครับ');
  await sendFile(b, 'ตารางเวร-ธันวาคม.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from('PK sample'));
  await sendFile(a, 'คู่มือการใช้เครื่องวัดความดัน.pdf', 'application/pdf', Buffer.from('%PDF-1.4 sample'));
  await sendFile(a, 'หน้าห้องประชุม.png', 'image/png', ICON, 'image');
  await sendFile(a, 'โลโก้.png', 'image/png', LOGO, 'image');
  const ann = await (await say(hrd, 'แจ้งเปลี่ยนเวลาประชุมประจำเดือน เป็นวันศุกร์ 13.30 น. ที่ห้องประชุมใหญ่')).json();
  await request.put(`/api/v1/conversations/${conv.id}/pins/${ann.id}`, { headers: hrd.auth });
  await say(b, 'ขอบคุณครับ');
  const dm = await (await request.post('/api/v1/conversations/direct', { headers: a.auth, data: { userId: d.userId } })).json();
  await request.post(`/api/v1/conversations/${dm.id}/messages`, { headers: a.auth, data: { type: 'text', body: 'พรทิพย์ ช่วยส่งรายงานให้พี่ก่อนบ่ายสองได้ไหมคะ', clientMsgId: tag + 'dm' } });

  // Attendance: an area around the hospital, photo with every clock-in.
  const st = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: hrd.auth })).json();
  await request.put(`/api/v1/orgs/${org.id}/attendance/settings`, {
    headers: hrd.auth,
    data: { ...st, areaMode: 'circle', officeLat: OFFICE.latitude, officeLng: OFFICE.longitude, officeRadiusM: 300, photoRequired: true, workdays: [1, 2, 3, 4, 5, 6, 7], holidays: [{ date: '2026-12-05', name: 'วันพ่อแห่งชาติ' }, { date: '2026-12-10', name: 'วันรัฐธรรมนูญ' }, { date: '2026-12-31', name: 'วันสิ้นปี' }] },
  });
  for (const u of [a, b]) await request.post(`/api/v1/orgs/${org.id}/attendance/clock`, { headers: u.auth, data: { kind: 'in', lat: OFFICE.latitude, lng: OFFICE.longitude } });

  // ---------------- Staff on a phone ----------------
  const ctx = await browser.newContext({ ...PHONE, geolocation: AWAY, permissions: ['geolocation', 'camera', 'microphone'] });
  const p = await ctx.newPage();
  await p.goto('/login');
  await p.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(`${nid[0]}-${nid.slice(1, 5)}-${nid.slice(5, 10)}-${nid.slice(10, 12)}-${nid[12]}`);
  await p.getByLabel('รหัสผ่าน', { exact: true }).fill(TEMP);
  await shot(p, '01-login');
  await p.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(p.getByRole('heading', { name: 'ตั้งรหัสผ่านใหม่' })).toBeVisible();
  await p.getByLabel('รหัสผ่านปัจจุบัน').fill(TEMP);
  await p.getByLabel('รหัสผ่านใหม่', { exact: true }).fill('Pornthip.2569');
  await p.getByLabel('ยืนยันรหัสผ่านใหม่').fill('Pornthip.2569');
  await shot(p, '02-new-password');
  await p.getByRole('button', { name: 'บันทึกรหัสผ่าน' }).click();
  await p.waitForTimeout(1500);
  const alertText = await p.getByRole('alert').allTextContents().catch(() => []);
  if (alertText.length) console.log('change password says:', alertText.join(' | '));
  await expect(p.getByRole('heading', { name: 'ตั้งรหัสผ่านใหม่' })).toHaveCount(0, { timeout: 10_000 });
  const terms = p.getByRole('dialog', { name: 'ข้อกำหนดและความเป็นส่วนตัว' });
  if (await terms.isVisible({ timeout: 8_000 }).catch(() => false)) {
    await shot(p, '03-terms');
    await terms.getByRole('checkbox').check();
    await terms.getByRole('button', { name: 'ยอมรับและเริ่มใช้งาน' }).click();
  }
  const later = p.getByRole('button', { name: 'ไว้ทีหลัง' });
  if (await later.isVisible({ timeout: 2_000 }).catch(() => false)) await later.click();
  await p.goto('/chats');
  await expect(p.locator('.chat-item').first()).toBeVisible();
  await shot(p, '04-chat-list');
  await p.locator('.chat-item', { hasText: 'งานการพยาบาลผู้ป่วยนอก' }).click();
  await expect(p.locator('.chat-ann')).toBeVisible();
  await p.waitForTimeout(1200); // pictures load
  await shot(p, '05-chat');
  await p.getByRole('button', { name: 'เพิ่มเติม' }).click();
  await shot(p, '06-plus');
  await p.getByRole('button', { name: 'เพิ่มเติม' }).click();
  await p.getByLabel('แนบรูป').setInputFiles([
    { name: 'บอร์ดประชาสัมพันธ์.png', mimeType: 'image/png', buffer: ICON },
    { name: 'โลโก้.png', mimeType: 'image/png', buffer: LOGO },
  ]);
  await expect(p.getByRole('dialog', { name: 'ตรวจก่อนส่ง' })).toBeVisible();
  await shot(p, '07-check-before-send');
  await p.getByRole('button', { name: 'ยกเลิกการส่ง' }).click();
  await p.getByRole('button', { name: 'อัดข้อความเสียง' }).click();
  await expect(p.getByRole('button', { name: 'ส่งข้อความเสียง' })).toBeVisible();
  await p.waitForTimeout(1500);
  await shot(p, '08-voice');
  await p.getByRole('button', { name: 'ยกเลิกข้อความเสียง' }).click();
  // Long press on a message opens its menu.
  const bubble = p.locator('.msg', { hasText: 'รับทราบครับ' }).locator('.bubble');
  const box = (await bubble.boundingBox())!;
  await bubble.evaluate((el, { x, y }) => el.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', clientX: x, clientY: y, bubbles: true, isPrimary: true })), { x: box.x + 20, y: box.y + 10 });
  await p.waitForTimeout(700);
  await bubble.evaluate((el) => el.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true, isPrimary: true })));
  await expect(p.locator('.msg-menu .menu').first()).toBeVisible();
  await shot(p, '09-message-menu');
  await p.locator('.menu-backdrop').first().click({ position: { x: 10, y: 10 } });
  await p.locator('.photo-tile').first().click();
  await expect(p.getByRole('dialog', { name: 'ดูรูป' })).toBeVisible();
  await shot(p, '10-photo-viewer');
  await p.keyboard.press('Escape');
  await p.locator('.chat-ann-head').click();
  await shot(p, '11-chat-announcements');
  await p.locator('.chat-ann-head').click();

  // Clocking in from outside the area, with a reason and a photo.
  await p.goto('/attendance');
  await expect(p.getByTestId('area-status')).toContainText('ยังไม่ถึงพื้นที่ลงเวลา', { timeout: 15_000 });
  await shot(p, '12-attendance');
  await p.getByRole('button', { name: 'ลงเวลาเข้างาน' }).click();
  const why = p.getByRole('dialog', { name: 'ลงเวลาเข้างานนอกพื้นที่' });
  await why.getByLabel('ไปราชการ / ประชุมนอกสถานที่').check();
  await why.locator('textarea').fill('ประชุมที่ สสจ. ตั้งแต่ 8.30 น.');
  await shot(p, '13-outside-reason');
  await why.getByRole('button', { name: /ลงเวลา|ถัดไป|ตกลง/ }).last().click();
  const cam = p.getByRole('dialog', { name: 'ถ่ายรูปลงเวลาเข้างาน' });
  await expect(cam.getByRole('button', { name: 'ถ่ายรูป' })).toBeEnabled({ timeout: 15_000 });
  await p.waitForTimeout(800);
  await shot(p, '14-clock-camera');
  await cam.getByRole('button', { name: 'ถ่ายรูป' }).click();
  await cam.getByRole('button', { name: /ใช้รูปนี้/ }).click();
  await expect(cam).toHaveCount(0, { timeout: 15_000 });
  await shot(p, '15-attendance-done', true);
  await ctx.close();
  const xf = await (await request.post(`/api/v1/files?announcementOrg=${org.id}`, { headers: hrd.auth, multipart: { file: { name: 'แนวทางการลาพักผ่อน-2570.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 sample') } } })).json();
  await request.post(`/api/v1/orgs/${org.id}/announcements`, {
    headers: hrd.auth,
    data: { title: 'แนวทางการลาพักผ่อนประจำปี 2570', body: 'เจ้าหน้าที่ทุกท่านโปรดอ่านแนวทางการลาในไฟล์แนบ และยื่นความประสงค์ภายในวันที่ 15 ธันวาคม', requireAck: true, pinned: false, departmentIds: [], fileIds: [xf.id], links: [{ url: 'https://forms.gle/example', title: 'แบบฟอร์มยื่นความประสงค์ลาพักผ่อน' }] },
  });
  // A fresh phone session for the rest (a long run wears out the test browser).
  const ctx2 = await browser.newContext({ ...PHONE, geolocation: OFFICE, permissions: ['geolocation'] });
  const p2 = await ctx2.newPage();
  await p2.goto('/login?next=/announcements');
  await p2.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(nid);
  await p2.getByLabel('รหัสผ่าน', { exact: true }).fill('Pornthip.2569');
  await p2.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await p2.waitForURL((u) => u.pathname === '/announcements');
  if (await p2.getByRole('button', { name: 'ไว้ทีหลัง' }).isVisible({ timeout: 2_000 }).catch(() => false)) await p2.getByRole('button', { name: 'ไว้ทีหลัง' }).click();

  // An announcement with a file, a link, and "acknowledge".
  const pop = p2.getByRole('dialog', { name: /แนวทางการลาพักผ่อน/ });
  if (!(await pop.isVisible({ timeout: 4_000 }).catch(() => false))) await p2.locator('.ann-card', { hasText: 'แนวทางการลาพักผ่อน' }).first().click();
  if (await pop.isVisible({ timeout: 6_000 }).catch(() => false)) {
    await p2.waitForTimeout(1000); // the link card loads
    await shot(p2, '16-announcement');
    const ack = pop.getByRole('button', { name: 'รับทราบ' });
    if (await ack.isVisible().catch(() => false)) await ack.click();
    const close = pop.getByRole('button', { name: /ปิด/ });
    if (await pop.isVisible().catch(() => false) && (await close.count())) await close.first().click();
  }
  await shot(p2, '17-announcements', true);

  // Me: profile picture, password, two-step sign-in, install as an app.
  await p2.goto('/me');
  await shot(p2, '18-me');
  await p2.getByLabel('เปลี่ยนรูปโปรไฟล์').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: ICON });
  await expect(p2.getByRole('dialog', { name: 'จัดรูปโปรไฟล์' })).toBeVisible();
  await shot(p2, '19-avatar-crop');
  await p2.getByRole('dialog', { name: 'จัดรูปโปรไฟล์' }).getByRole('button', { name: 'ใช้รูปนี้' }).click();
  await p2.locator('.mfa-box').scrollIntoViewIfNeeded();
  await shot(p2, '20-security');
  await ctx2.close();

  // ---------------- HRD on a computer ----------------
  const hctx = await browser.newContext({ ...DESK, geolocation: OFFICE, permissions: ['geolocation'] });
  const h = await hctx.newPage();
  await h.goto('/login?next=/org');
  await h.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(hrd.email);
  await h.getByLabel('รหัสผ่าน', { exact: true }).fill(PW);
  await h.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await h.waitForURL((u) => u.pathname === '/org');
  if (await h.getByRole('button', { name: 'ไว้ทีหลัง' }).isVisible({ timeout: 2_000 }).catch(() => false)) await h.getByRole('button', { name: 'ไว้ทีหลัง' }).click();
  await expect(h.locator('ul.people li').first()).toBeVisible();
  await shot(h, '31-org-members');
  await h.getByRole('button', { name: 'แก้ไข สมศรี ใจดี' }).click();
  await shot(h, '32-member-edit');
  await h.keyboard.press('Escape');
  await h.goto('/attendance?tab=report');
  await shot(h, '33-att-report');
  await h.goto('/attendance?tab=log');
  await h.waitForTimeout(800);
  await shot(h, '34-att-log');
  await h.goto('/attendance?tab=settings');
  await expect(h.getByRole('heading', { name: 'เวลาทำงาน' })).toBeVisible();
  await shot(h, '35-att-settings', true);
  await h.goto('/announcements');
  await h.getByRole('button', { name: 'ประกาศใหม่' }).click();
  const dlg = h.getByRole('dialog', { name: 'ประกาศใหม่' });
  await dlg.getByLabel('หัวข้อ').fill('ประชาสัมพันธ์ตรวจสุขภาพประจำปี');
  await dlg.getByLabel('รายละเอียด').fill('ขอเชิญเจ้าหน้าที่ทุกท่านตรวจสุขภาพประจำปี ระหว่างวันที่ 1-5 ธันวาคม ที่ตึกผู้ป่วยนอก');
  await dlg.getByLabel('แนบไฟล์ในประกาศ').setInputFiles({ name: 'ตารางนัดตรวจสุขภาพ.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('PK') });
  await dlg.getByRole('button', { name: 'แนบลิงก์' }).click();
  await dlg.getByLabel('ลิงก์', { exact: true }).fill('forms.gle/health-check');
  await dlg.getByLabel('ชื่อลิงก์').fill('ลงชื่อจองคิวตรวจ');
  await dlg.getByRole('button', { name: 'เพิ่มลิงก์' }).click();
  await shot(h, '36-ann-new');
  await dlg.getByRole('button', { name: 'ประกาศ', exact: true }).click();
  await expect(dlg).toHaveCount(0);
  await h.goto('/stats');
  await expect(h.getByRole('heading', { name: 'สถิติการใช้งาน' })).toBeVisible();
  await shot(h, '37-stats');
  const start = Date.now();
  const meeting = await (await request.post('/api/v1/meetings', { headers: hrd.auth, data: { orgId: org.id, title: 'ประชุมคณะกรรมการบริหาร', startAt: start, endAt: start + 3_600_000, participantIds: [a.id, b.id] } })).json();
  await h.goto('/meetings/' + meeting.id);
  const open = h.getByRole('button', { name: 'เปิดลิงก์สำหรับแขก' });
  await open.waitFor({ timeout: 10_000 }).catch(() => undefined); // the card loads after the page
  if (await open.isVisible().catch(() => false)) await open.click();
  await h.getByLabel('ลิงก์สำหรับแขก').waitFor({ timeout: 10_000 }).catch(() => undefined);
  await shot(h, '38-meeting-guest-link');
  const guestUrl = await h.getByLabel('ลิงก์สำหรับแขก').inputValue().catch(() => '');
  await hctx.close();
  if (guestUrl) {
    const g = await (await browser.newContext(DESK)).newPage();
    await g.goto(new URL(guestUrl).pathname);
    await expect(g.getByRole('heading', { name: 'ประชุมคณะกรรมการบริหาร' })).toBeVisible();
    await shot(g, '39-guest-join');
  }
});
