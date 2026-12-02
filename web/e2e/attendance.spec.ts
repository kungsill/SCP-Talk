import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);
const OFFICE = { latitude: 13.759, longitude: 100.485 };

interface Account {
  email: string;
  token: string;
  id: string;
  name: string;
}
async function register(request: APIRequestContext, name: string): Promise<Account> {
  const email = `${name.toLowerCase()}-${tag}-${Math.random().toString(36).slice(2, 6)}@e2e.local`;
  const r = await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } });
  const b = await r.json();
  return { email, token: b.accessToken, id: b.user.id, name };
}
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function open(browser: Browser, a: Account, path: string, geo?: { latitude: number; longitude: number }): Promise<Page> {
  const ctx = await browser.newContext(geo ? { geolocation: geo, permissions: ['geolocation'] } : {});
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/attendance**');
  return page;
}
const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
};

test('clock in/out inside the office area, correction through approval, monthly report', async ({ browser, request }) => {
  const head = await register(request, 'Head');
  const nurse = await register(request, 'Nurse');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(head), data: { name: 'ลงเวลา ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(nurse), data: { inviteCode: org.inviteCode } });

  // Admin sets the office location from the browser and a 200 m radius.
  const h = await open(browser, head, '/attendance/admin?tab=settings', OFFICE);
  await h.getByRole('radio', { name: /วงกลม/ }).check();
  await h.getByRole('button', { name: 'ใช้ตำแหน่งปัจจุบัน' }).click();
  await expect(h.getByLabel('ละติจูด')).toHaveValue('13.759');
  await h.getByRole('button', { name: 'บันทึก' }).click();
  await expect(h.locator('.save-bar')).toContainText('บันทึกแล้ว');
  // Work starts at midnight so today's clock-in is always late, whatever time the test runs.
  const cur = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth(head) })).json();
  expect((await request.put(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth(head), data: { ...cur, workStart: '00:00', workEnd: '23:59', graceMinutes: 0, workdays: [1, 2, 3, 4, 5, 6, 7], earlyOutLock: true } })).status()).toBe(200);

  // Unlisted members cannot clock outside, even with a reason. In the office: accepted.
  const away = await open(browser, nurse, '/attendance', { latitude: 13.9, longitude: 100.6 });
  await expect(away.getByTestId('area-status')).toContainText('ยังไม่ถึงพื้นที่ลงเวลา');
  await expect(away.getByRole('button', { name: 'ลงเวลาเข้างาน' })).toBeDisabled();
  await expect(away.getByRole('dialog', { name: 'ลงเวลาเข้างานนอกพื้นที่' })).toHaveCount(0);
  const n = await open(browser, nurse, '/attendance', { latitude: 13.7591, longitude: 100.4851 });
  await n.getByRole('button', { name: 'ลงเวลาเข้างาน' }).click();
  await expect(n.locator('.clock-today')).toContainText('เข้า');
  await expect(n.getByRole('button', { name: 'ลงเวลาเข้างาน' })).toHaveCount(0); // one button: now it is ออกงาน
  // While at work, clocking out stays closed until the end of the work day.
  await expect(n.getByTestId('clock-out-locked')).toBeDisabled();
  await expect(n.locator('.clock-locked')).toContainText('สแกนออกได้ตั้งแต่ 23:59 น.');
  await expect(n.getByRole('button', { name: 'ลงเวลาออกงาน' })).toHaveCount(0);
  // HRD switches the lock off: clocking out opens.
  const locked = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth(head) })).json();
  expect((await request.put(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth(head), data: { ...locked, earlyOutLock: false } })).status()).toBe(200);
  await n.reload();
  await n.getByRole('button', { name: 'ลงเวลาออกงาน' }).click();
  await expect(n.locator('.clock-done')).toContainText('ลงเวลาครบแล้ว');
  await expect(n.locator('.clock-today')).not.toContainText('ออก —');
  await shot(n, '22-attendance');

  // Days before joining are not absences.
  await expect(n.locator('.att-table tbody tr', { hasText: 'ขาด' })).toHaveCount(0);

  // Late today because the scanner failed: request the real time, approved by the admin.
  const late = n.locator('.att-table tbody tr', { hasText: 'สาย' });
  await late.getByRole('button', { name: 'ขอแก้เวลา' }).click();
  const dlg = n.getByRole('dialog', { name: 'ขอแก้เวลา' });
  await dlg.getByLabel('รายการ').selectOption('in');
  await dlg.getByLabel('เวลาที่ถูกต้อง').fill('07:55');
  await dlg.getByLabel('เหตุผล').fill('มาถึง 07:55 แต่ระบบล่ม');
  await dlg.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await n.getByRole('link', { name: 'ดูคำขอ' }).click();
  const approvalUrl = new URL(n.url()).pathname;
  await h.goto(approvalUrl);
  await h.getByRole('button', { name: 'อนุมัติ', exact: true }).click();
  await expect(h.locator('.appr-status')).toHaveText('อนุมัติแล้ว');
  await n.goto('/attendance');
  const fixed = n.locator('.att-table tbody tr', { hasText: 'แก้ไขแล้ว' });
  await expect(fixed).toHaveCount(1);
  await expect(fixed).toContainText('07:55');
  await expect(n.locator('.clock-today')).toContainText('เข้า 07:55'); // corrected entry replaced the clock-in

  // Monthly report and CSV download.
  await h.goto('/attendance?tab=report');
  await expect(h.locator('.att-table tbody tr', { hasText: 'Nurse' })).toBeVisible();
  const dl = h.waitForEvent('download');
  await h.getByRole('button', { name: 'ดาวน์โหลด CSV' }).click();
  expect((await dl).suggestedFilename()).toMatch(/^attendance-\d{4}-\d{2}\.csv$/);
  await shot(h, '23-attendance-report');
});
