import { expect, test } from '@playwright/test';

// A clock-in face scan that cannot finish (the test camera shows no face, as
// a phone in a dark room might): each one closed is counted and HRD sees it;
// after three the person may send the scan to HRD, taking each step by hand.
// The test server runs without the face service, so that scan lands as
// "waiting for HRD" (a real server would check the pictures first).
test.setTimeout(150_000);

const PASSWORD = 'Passw0rd!web';

test('scans given up count, then go to HRD; HRD sees every failed scan', async ({ browser, request }) => {
  const email = `giveup-${Date.now().toString(36)}@e2e.local`;
  const reg = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: 'Evening Nurse', platform: 'e2e' } })).json();
  const auth = { Authorization: 'Bearer ' + reg.accessToken };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'เวรเย็น' } })).json();
  const st = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth })).json();
  const open = { workStart: '00:00', workEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7], earlyOutLock: false };
  expect((await request.put(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth, data: { ...st, ...open, faceRequired: true } })).ok()).toBe(true);

  const ctx = await browser.newContext({ permissions: ['camera'], viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent('/attendance'));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/attendance*');

  const scan = page.getByRole('dialog', { name: /สแกนใบหน้า ลงเวลาเข้างาน/ });
  const result = page.locator('.face-result');
  for (let i = 1; i <= 3; i++) {
    if (i === 1) await page.getByRole('button', { name: 'ลงเวลาเข้างาน' }).click();
    else await result.getByRole('button', { name: 'สแกนอีกครั้ง', exact: true }).click();
    await expect(scan).toBeVisible();
    // Stuck on the first step: more help appears, and the screen light can be switched on.
    await expect(scan.locator('.face-scan-hint').last()).toContainText(/วงรี|ระดับสายตา/, { timeout: 20_000 });
    if (i === 1) {
      await scan.getByRole('button', { name: 'เปิดไฟหน้าจอ' }).click();
      await expect(page.locator('.dialog-backdrop.face-lamp')).toBeVisible();
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/face-lamp.png` });
    }
    await scan.getByRole('button', { name: 'ปิด', exact: true }).click();
    await expect(result).toContainText('ยังสแกนเข้างานไม่สำเร็จ');
  }
  await expect(result).toContainText('ไม่สำเร็จ 3 ครั้งแล้ว');

  // Send to HRD: a step that will not show can be taken by hand.
  await result.getByRole('button', { name: 'สแกนอีกครั้งและส่งให้ HRD ตรวจ' }).click();
  await expect(scan).toBeVisible();
  for (let step = 0; step < 3; step++) {
    await scan.getByRole('button', { name: /ถ่ายท่านี้เลย/ }).click({ timeout: 20_000 });
    // The last picture sends the scan and closes the dialog.
    if (step < 2) await expect(scan.locator('.face-scan-steps li').nth(step)).toHaveClass(/done/);
  }
  await expect(scan).toBeHidden({ timeout: 20_000 });
  await expect(result).toContainText('ลงเวลาเข้างานแล้ว รอ HRD ตรวจ', { timeout: 20_000 });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/face-sent-to-hrd.png` });

  // HRD's daily log lists the three scans that clocked nothing, and why.
  const log = await (await request.get(`/api/v1/orgs/${org.id}/attendance/log`, { headers: auth })).json();
  expect(log.failures).toHaveLength(3);
  expect(log.failures[0].reason).toContain('สแกนไม่เสร็จ');
  expect(log.failures[0].reason).toContain('มองตรงที่กล้อง');
  expect(log.records).toHaveLength(1);
  expect(log.records[0].faceStatus).toBe('review');

  await page.goto('/attendance?tab=log');
  await page.getByRole('tab', { name: /สแกนไม่ผ่าน 3/ }).click();
  await expect(page.locator('.att-log tbody tr')).toHaveCount(3);
  await expect(page.locator('.att-log tbody tr').first()).toContainText('สแกนเข้า');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/hrd-failed-scans.png` });
  await ctx.close();
});
