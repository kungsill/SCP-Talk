import { expect, test } from '@playwright/test';

// HRD's morning check: the admin overview counts yesterday's people whose times
// are not complete and links to the day's "ต้องตาม" list; a failed scan that was
// never made good is listed there until HRD adds the time.
const PASSWORD = 'Passw0rd!web';

test('follow-up list: failed scan shows until HRD adds the time; admin overview links to yesterday', async ({ browser, request }) => {
  const email = `follow-${Date.now().toString(36)}@e2e.local`;
  const reg = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: 'Ward Nurse', platform: 'e2e' } })).json();
  const auth = { Authorization: 'Bearer ' + reg.accessToken };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'ตามแก้เวลา' } })).json();
  const st = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth })).json();
  const open = { workStart: '00:00', workEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7], earlyOutLock: false, faceRequired: true };
  expect((await request.put(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth, data: { ...st, ...open } })).ok()).toBe(true);
  const ch = await (await request.post(`/api/v1/orgs/${org.id}/attendance/face/challenge`, { headers: auth, data: { kind: 'in' } })).json();
  expect((await request.post(`/api/v1/orgs/${org.id}/attendance/face/challenge/${ch.id}/abandon`, { headers: auth, data: { reason: 'ภาพมืด' } })).ok()).toBe(true);

  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await page.goto('/login?next=' + encodeURIComponent('/admin'));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/admin*');

  // New organization: nothing from yesterday; the card opens yesterday's list.
  const card = page.locator('.admin-exec-kpi', { hasText: 'เวลาเมื่อวาน' });
  await expect(card).toContainText('เวลาเมื่อวานครบทุกคน');
  await card.click();
  await page.waitForURL(/\/attendance\?tab=log&filter=follow&date=/);
  await expect(page.getByRole('tab', { name: /ต้องตาม/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('วันนี้ไม่มีใครต้องตามแก้เวลา')).toBeVisible();

  // Today: the failed clock-in is listed.
  await page.goto('/attendance?tab=log&filter=follow');
  const tab = page.getByRole('tab', { name: 'ต้องตาม 1' });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const row = page.locator('.att-follow tbody tr');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Ward Nurse');
  await expect(row).toContainText('สแกนเข้าไม่ผ่าน ยังไม่มีเวลาเข้า');

  // HRD adds the time from the person's history; the list empties.
  await row.getByRole('button').first().click();
  await page.getByRole('row', { name: /— สแกนเข้าไม่ผ่าน/ }).getByRole('button', { name: 'แก้เวลาเข้า' }).click();
  await page.locator('.hrd-adjust-box').getByRole('button', { name: 'บันทึกเวลา' }).click();
  await expect
    .poll(async () => (await (await request.get(`/api/v1/orgs/${org.id}/attendance/log`, { headers: auth })).json()).records.map((r: { kind: string }) => r.kind))
    .toEqual(['in']);
  await page.reload();
  await expect(page.getByRole('tab', { name: /^ต้องตาม\s*$/ })).toBeVisible();
  await expect(page.getByText('ตอนนี้ยังไม่มีใครต้องตาม')).toBeVisible();

  // The management figures count HRD's fix and the failed scan; copied as text for a report.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/admin?section=stats');
  const results = page.locator('.stats-results');
  await expect(results).toContainText('ผลการใช้งาน 14 วัน');
  await expect(results.locator('li', { hasText: 'HRD เพิ่มหรือแก้เวลาให้' })).toContainText('1');
  await expect(results.locator('li', { hasText: 'สแกนใบหน้าไม่ผ่าน' })).toContainText('1');
  await results.getByRole('button', { name: 'คัดลอกเป็นข้อความ' }).click();
  await expect(results.getByRole('button', { name: 'คัดลอกแล้ว' })).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('สรุปการใช้ SCP Talk · ตามแก้เวลา');
  expect(text).toContain('HRD เพิ่ม/แก้ให้ 1 ครั้ง');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/stats-results.png`, fullPage: true });
});
