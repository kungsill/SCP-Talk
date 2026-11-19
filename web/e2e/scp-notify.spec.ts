import { expect, test } from '@playwright/test';

test('PHP/Node-style website integration: consent, delivery and unsubscribe', async ({ browser, request, baseURL }) => {
  const password = 'Passw0rd!notify';
  const account = async (name: string) => {
    const email = `${crypto.randomUUID()}@notify.local`;
    const r = await request.post('/api/v1/auth/register', { data: { email, password, displayName: name, platform: 'e2e' } });
    expect(r.ok()).toBeTruthy();
    const body = await r.json();
    return { email, headers: { Authorization: 'Bearer ' + body.accessToken } };
  };
  const owner = await account('ผู้ดูแลระบบ');
  const nurse = await account('พยาบาลตัวอย่าง');
  const org = await (await request.post('/api/v1/orgs', { headers: owner.headers, data: { name: 'โรงพยาบาลตัวอย่าง' } })).json();
  await request.post('/api/v1/orgs/join', { headers: nurse.headers, data: { inviteCode: org.inviteCode } });
  const contexts = [];
  const open = async (user: typeof owner, path: string, phone = false) => {
    const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 820 } });
    contexts.push(ctx);
    const page = await ctx.newPage();
    page.on('dialog', d => void d.accept());
    await page.goto('/login?next=' + encodeURIComponent(path));
    await page.getByLabel('อีเมล').fill(user.email);
    await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
    await page.waitForURL('**' + path);
    return page;
  };
  try {
    const admin = await open(owner, '/work');
    await admin.locator('.workbench').getByRole('link', { name: 'SCP Notify', exact: true }).click();
    await admin.waitForURL('**/notify/admin');
    await admin.getByLabel('ชื่อเว็บไซต์', { exact: true }).fill('Refer SCP');
    await admin.getByLabel('ลิงก์เว็บไซต์', { exact: true }).fill('https://refer.example.test/bookings');
    await admin.getByRole('button', { name: 'สร้างช่องทางแจ้งเตือน' }).click();
    const key = admin.getByLabel('กุญแจเชื่อมต่อ SCP Notify');
    await expect(key).toBeVisible();
    const token = await key.inputValue();
    await admin.getByRole('region', { name: 'ชุดตั้งค่าเว็บไซต์' }).getByRole('button', { name: 'ส่งทดสอบให้ฉัน' }).click();
    await expect(admin.getByRole('status')).toContainText('ส่งข้อความทดสอบเข้าบัญชีของคุณแล้ว');
    // Exercise the shipped server-side Node client, using the same HTTP API as PHP.
    const { SCPNotify } = await import('../../tools/notify/client.mjs');
    const source = new SCPNotify(baseURL!, token);
    const connection = await source.connect('nurse-42');
    expect((await source.status(connection.id)).status).toBe('pending');
    const path = new URL(connection.connectUrl).pathname;
    const staff = await open(nurse, path, true);
    await expect(staff.getByRole('heading', { name: 'รับแจ้งเตือนจาก Refer SCP' })).toBeVisible();
    await expect(staff.getByText('nurse-42', { exact: true })).toBeVisible();
    await staff.getByRole('button', { name: 'ยืนยันรับแจ้งเตือน' }).click();
    await expect(staff.getByRole('heading', { name: 'เชื่อมต่อแล้ว' })).toBeVisible();
    const state = await source.status(connection.id);
    expect(state.status).toBe('connected');
    const message = { recipientId: state.recipientId, eventId: 'booking:42:created', title: 'จองเวรสำเร็จ', body: 'เวรวันที่ 25 พฤศจิกายน', url: 'https://refer.example.test/bookings/42' };
    expect((await source.send(message)).duplicate).toBe(false);
    expect((await source.send(message)).duplicate).toBe(true);
    await staff.getByRole('link', { name: 'ดูเว็บไซต์ที่เชื่อมต่อ' }).click();
    const inbox = staff.getByRole('region', { name: 'การแจ้งเตือนจากเว็บไซต์' });
    await expect(inbox.locator('article')).toHaveCount(1);
    await expect(inbox).toContainText('Refer SCP · จองเวรสำเร็จ');
    await expect(inbox.getByRole('link', { name: 'เปิดดูรายละเอียด' })).toHaveAttribute('href', message.url);
    await expect(staff.getByRole('region', { name: 'จัดการเว็บไซต์ SCP Notify' })).toHaveCount(0);
    if (process.env.SHOTS) await staff.screenshot({ path: process.env.SHOTS + '/scp-notify-phone.png', fullPage: true });
    await admin.reload();
    await expect(admin.getByLabel('กุญแจเชื่อมต่อ SCP Notify')).toHaveCount(0);
    await admin.getByRole('button', { name: 'สร้างกุญแจใหม่', exact: true }).click();
    await expect(key).toBeVisible();
    await expect(source.connect('old-key')).rejects.toMatchObject({ status: 401 });
    source.token = await key.inputValue();
    expect((await source.send({ ...message, eventId: 'booking:42:updated' })).status).toBe('accepted');
    if (process.env.SHOTS) {
      await admin.getByRole('button', { name: 'คัดลอกแล้ว ซ่อนกุญแจ' }).click();
      await admin.evaluate(() => window.scrollTo(0, 0));
      await admin.screenshot({ path: process.env.SHOTS + '/scp-notify-admin-desktop.png', fullPage: true });
      await admin.setViewportSize({ width: 393, height: 851 });
      await admin.evaluate(() => window.scrollTo(0, 0));
      await admin.screenshot({ path: process.env.SHOTS + '/scp-notify-admin-phone.png' });
      await admin.setViewportSize({ width: 1366, height: 820 });
    }
    await staff.getByRole('button', { name: 'ยกเลิกรับแจ้งเตือน', exact: true }).click();
    await expect(staff.getByRole('button', { name: 'ยกเลิกรับแจ้งเตือน', exact: true })).toHaveCount(0);
    await expect(source.send({ ...message, eventId: 'booking:42:changed' })).rejects.toMatchObject({ status: 404 });
    await staff.goto('/notify/admin');
    await expect(staff.getByRole('alert')).toContainText('สำหรับผู้ดูแล');
    await expect(staff.getByRole('button', { name: 'สร้างช่องทางแจ้งเตือน' })).toHaveCount(0);
    await admin.reload();
    await expect(admin.getByLabel('กุญแจเชื่อมต่อ SCP Notify')).toHaveCount(0);
    await admin.getByRole('button', { name: 'ปิดการเชื่อมต่อ', exact: true }).click();
    await expect(admin.getByText('ปิดแล้ว', { exact: true })).toBeVisible();
    await expect(source.connect('nurse-43')).rejects.toMatchObject({ status: 401 });
  } finally { await Promise.all(contexts.map(ctx => ctx.close())); }
});
