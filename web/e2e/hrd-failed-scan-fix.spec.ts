import { expect, test } from '@playwright/test';

// A face scan that clocked nothing shows on HRD's "failed scans" tab; from
// there HRD opens the person and "แก้เวลาเข้า" is filled with that scan's time.
const PASSWORD = 'Passw0rd!web';

test('HRD adds the time of a failed scan in two clicks', async ({ browser, request }) => {
  const email = `hrdfix-${Date.now().toString(36)}@e2e.local`;
  const reg = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: 'Night Nurse', platform: 'e2e' } })).json();
  const auth = { Authorization: 'Bearer ' + reg.accessToken };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'แก้เวลา' } })).json();
  const st = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth })).json();
  const open = { workStart: '00:00', workEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7], earlyOutLock: false, faceRequired: true };
  expect((await request.put(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth, data: { ...st, ...open } })).ok()).toBe(true);

  // A clock-in scan given up: nothing is clocked, the failure is kept.
  const ch = await (await request.post(`/api/v1/orgs/${org.id}/attendance/face/challenge`, { headers: auth, data: { kind: 'in' } })).json();
  expect((await request.post(`/api/v1/orgs/${org.id}/attendance/face/challenge/${ch.id}/abandon`, { headers: auth, data: { reason: 'ภาพมืด' } })).ok()).toBe(true);
  const log = await (await request.get(`/api/v1/orgs/${org.id}/attendance/log`, { headers: auth })).json();
  expect(log.failures).toHaveLength(1);
  const at = new Date(log.failures[0].at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' });

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent('/attendance?tab=log'));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/attendance*');
  await page.getByRole('tab', { name: /สแกนไม่ผ่าน 1/ }).click();
  await page.locator('.att-log tbody tr').first().getByRole('button').first().click();

  const today = page.locator('.att-table tbody tr').filter({ hasText: 'สแกนเข้าไม่ผ่าน' });
  await expect(today).toContainText(`สแกนเข้าไม่ผ่าน ${at} น.`);
  await today.getByRole('button', { name: 'แก้เวลาเข้า' }).click();
  const form = page.locator('.hrd-adjust-box');
  await expect(form.getByLabel('เวลา (HH:MM)')).toHaveValue(at);
  await expect(form.getByLabel('หมายเหตุ')).toHaveValue(`สแกนใบหน้าเข้างานตอน ${at} น. แต่ระบบไม่ผ่าน HRD เพิ่มให้`);
  await form.getByRole('button', { name: 'บันทึกเวลา' }).click();
  await expect(today).toContainText(at);
  await ctx.close();
});
