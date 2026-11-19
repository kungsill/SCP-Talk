import { expect, test } from '@playwright/test';

// HRD settings: 24-hour work hours, workday chips, holidays in Thai dates,
// and a save bar that appears only when something changed.
const PASSWORD = 'Passw0rd!web';

test('HRD sets work hours and holidays', async ({ browser, request }) => {
  const tag = Date.now().toString(36);
  const email = `hrd-${tag}@e2e.local`;
  const hr = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: 'งาน HRD', platform: 'e2e' } })).json();
  const auth = { Authorization: 'Bearer ' + hr.accessToken };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'โรงพยาบาลสีชมพู' } })).json();

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent('/attendance?tab=settings'));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL((u) => u.pathname.startsWith('/attendance'));

  await expect(page.getByRole('heading', { name: 'เวลาทำงาน' })).toBeVisible();
  await expect(page.locator('.save-bar')).toHaveCount(0); // nothing changed yet
  await page.getByLabel('เวลาเข้างาน ชั่วโมง').selectOption('07');
  await page.getByLabel('เวลาเข้างาน นาที').selectOption('30');
  await page.getByLabel('เวลาออกงาน ชั่วโมง').selectOption('16');
  await page.getByLabel('เวลาออกงาน นาที').selectOption('30');
  await page.getByRole('button', { name: 'เสาร์' }).click();
  await expect(page.locator('#hr-hours + p')).toContainText('จันทร์–เสาร์ 07:30–16:30 น.');
  await expect(page.locator('.save-bar')).toContainText('ยังไม่บันทึก');

  await page.getByLabel('วันที่หยุด').fill('2026-12-05');
  await expect(page.locator('.date-field')).toContainText('5 ธ.ค. 2569');
  await page.getByLabel('ชื่อวันหยุด').fill('วันพ่อแห่งชาติ');
  await page.getByRole('button', { name: 'เพิ่ม' }).click();
  await expect(page.locator('.holiday-list li')).toContainText(['วันพ่อแห่งชาติ']);

  await page.locator('.save-bar').getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.locator('.save-bar')).toContainText('บันทึกแล้ว');
  const saved = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth })).json();
  expect(saved.workStart).toBe('07:30');
  expect(saved.workEnd).toBe('16:30');
  expect(saved.workdays).toEqual([1, 2, 3, 4, 5, 6]);
  expect(saved.holidays).toEqual([{ date: '2026-12-05', name: 'วันพ่อแห่งชาติ' }]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/hr-settings.png`, fullPage: true });
});
